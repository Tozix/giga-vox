"""
Worker Node — точка входа (Socket.IO).

Запуск: python main.py

Воркер подключается к Master (Node.js backend) по Socket.IO,
принимает задачи на транскрибацию и возвращает результат.

Архитектура: сокет и heartbeat работают в отдельном потоке и никогда не блокируются
обработкой задач. Обработка (диаризация, транскрипция) выполняется в потоке воркера.
Так соединение не рвётся при длительной диаризации.
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import queue
import os
import signal
import threading
import time
import uuid
import warnings
from pathlib import Path
from typing import Any, Dict, List, Set, Tuple

warnings.filterwarnings("ignore", message=".*load_with_torchcodec.*")
warnings.filterwarnings("ignore", message=".*StreamingMediaDecoder.*")
warnings.filterwarnings("ignore", message=".*apply_effects_file.*")
from urllib.parse import urlencode, urlparse, urlunparse

import aiohttp
import psutil
import socketio

from config.config import Config
from logger import NestLogger
from services.node_protocol import (
    ResourceSnapshot,
    HeartbeatPayload,
    TaskOfferPayload,
    TaskProgressPayload,
    TaskResultPayload,
    TaskFailedPayload,
    TaskAcceptPayload,
    TaskRejectPayload,
)
from services.task_executor import (
    init_torch,
    preload_models,
    close_models,
    execute_transcription,
    get_runtime_limits,
)
from services.preflight_check import run_preflight_check

config = Config()
logger = NestLogger(name="WorkerNode", level=config.LOG_LEVEL, context="WorkerNode")


def _get_persistent_node_id() -> str:
    """Получает или создает постоянный ID ноды в файле."""
    id_file = Path(config.BASE_DIR) / ".node_id"
    if config.NODE_ID:
        node_id = config.NODE_ID
        try:
            id_file.write_text(node_id, encoding="utf-8")
        except Exception:
            pass
        return node_id

    if id_file.exists():
        try:
            return id_file.read_text(encoding="utf-8").strip()
        except Exception:
            pass

    new_id = f"worker-{uuid.uuid4().hex[:8]}"
    try:
        id_file.write_text(new_id, encoding="utf-8")
    except Exception:
        pass
    return new_id


NODE_ID = _get_persistent_node_id()

# Очереди между потоком сокета и потоком воркера
offer_queue: queue.Queue = queue.Queue()
out_queue: queue.Queue = queue.Queue()

# Состояние в потоке сокета (только там и меняется)
_active_jobs = 0
_running_jobs = 0
_running_tasks: Set[str] = set()
_socket_state_lock = threading.Lock()

# Отмена по запросу Master
_cancelled_tasks: Set[str] = set()
_cancelled_lock = threading.Lock()

_shutdown_event = threading.Event()
_worker_ready = threading.Event()

# Буфер результатов при разрыве соединения
_pending_results: List[Dict[str, Any]] = []
_pending_results_lock = threading.Lock()

# Socket.IO клиент (используется только в потоке сокета)
sio = socketio.AsyncClient(
    reconnection=True,
    reconnection_attempts=0,
    reconnection_delay=5,
    logger=False,
    engineio_logger=False,
)

_cpu_usage_lock = threading.Lock()
_last_cpu_pct = 0.0


def _resource_snapshot() -> ResourceSnapshot:
    limits = get_runtime_limits()
    with _socket_state_lock:
        active = _active_jobs
        running = _running_jobs
    with _cpu_usage_lock:
        cpu_pct = _last_cpu_pct
    return ResourceSnapshot(
        cpu_cores=limits.get(
            "cpu_count",
            config.NODE_CPU_LIMIT_CORES or os.cpu_count() or 1,
        ),
        mem_total_mb=config.NODE_MEM_LIMIT_MB
        or (psutil.virtual_memory().total // (1024 * 1024)),
        mem_available_mb=psutil.virtual_memory().available // (1024 * 1024),
        active_jobs=active,
        running_jobs=running,
        max_queue=config.NODE_MAX_QUEUE,
        cpu_usage_pct=cpu_pct,
    )


async def _send_heartbeat():
    """Фоновая задача для отправки heartbeat (только в потоке сокета)."""
    global _last_cpu_pct
    while not _shutdown_event.is_set():
        with _cpu_usage_lock:
            _last_cpu_pct = psutil.cpu_percent(interval=0.1)
        if sio.connected:
            try:
                snapshot = _resource_snapshot()
                with _socket_state_lock:
                    running = list(_running_tasks)
                payload = HeartbeatPayload(resources=snapshot, running_tasks=running)
                await sio.emit("heartbeat", payload.model_dump(), namespace="/ws/node")
            except Exception as e:
                logger.warn(f"Ошибка отправки heartbeat: {e}")
        await asyncio.sleep(config.HEARTBEAT_INTERVAL_SEC)


@sio.event(namespace="/ws/node")
async def connect():
    logger.info(f"Подключено к Master (NodeID: {NODE_ID})")
    asyncio.create_task(_resend_pending_results())


async def _resend_pending_results():
    if not _pending_results:
        return
    logger.info(f"Досылка {len(_pending_results)} результатов из буфера...")
    with _pending_results_lock:
        to_resend = list(_pending_results)
        _pending_results.clear()
    for item in to_resend:
        event = item.get("_event")
        payload = {k: v for k, v in item.items() if k != "_event"}
        success = await _emit_with_ack(event, payload)
        if not success:
            with _pending_results_lock:
                _pending_results.append(item)
            logger.warn(
                f"Не удалось дослать {event} для {payload.get('task_id')}, возвращено в буфер"
            )
        else:
            logger.info(f"Успешно дослано {event} для {payload.get('task_id')}")


async def _emit_with_ack(
    event: str, payload: Dict[str, Any], timeout: int = 60
) -> bool:
    if not sio.connected:
        return False
    try:
        ack_data = await sio.call(event, payload, namespace="/ws/node", timeout=timeout)
        if isinstance(ack_data, dict) and ack_data.get("ok"):
            return True
        logger.warn(f"ACK для {event} вернул ok=false: {ack_data}")
    except Exception as e:
        logger.warn(f"Ошибка при отправке {event} (ACK не получен): {e}")
    return False


@sio.event(namespace="/ws/node")
async def disconnect():
    logger.warn("Соединение с Master разорвано")


def _is_cancelled(task_id: str) -> bool:
    with _cancelled_lock:
        return task_id in _cancelled_tasks


def _should_accept_job() -> Tuple[bool, str]:
    """CPU-aware admission control."""
    limits = get_runtime_limits()
    max_jobs = limits.get("max_concurrent_jobs", config.CONCURRENT_TASKS)
    cpu_cores = limits.get("cpu_count", os.cpu_count() or 4)
    target_pct = float(limits.get("cpu_target_utilization", 0.9)) * 100.0
    admission_enabled = bool(limits.get("cpu_admission_enabled", True))
    admission_min_active = int(limits.get("cpu_admission_min_active_jobs", 1) or 0)

    with _socket_state_lock:
        active = _active_jobs
        running = _running_jobs

    cpu_pct = psutil.cpu_percent(interval=None)

    def _log_reject(reason: str) -> None:
        logger.info(
            f"Admission: отклонена задача (reason={reason}, active={active}, "
            f"running={running}, max_jobs={max_jobs}, node_max_queue={config.NODE_MAX_QUEUE}, "
            f"cpu_pct={cpu_pct:.0f}%, target_pct={target_pct:.0f}%, "
            f"admission_enabled={admission_enabled}, "
            f"admission_min_active={admission_min_active}, cpu_cores={cpu_cores})"
        )

    if active >= config.NODE_MAX_QUEUE:
        _log_reject("queue full")
        return False, "queue full"
    if active >= max_jobs:
        _log_reject("max concurrent jobs reached")
        return False, "max concurrent jobs reached"

    if admission_enabled and active >= admission_min_active and cpu_pct >= target_pct:
        _log_reject("cpu saturated")
        return False, "cpu saturated"

    return True, ""


@sio.on("task_offer", namespace="/ws/node")
async def on_task_offer(data: Dict[str, Any]):
    """Принимаем задачу и кладём в очередь воркеру. Сокет-поток не блокируется."""
    global _active_jobs

    if not _worker_ready.is_set():
        try:
            await sio.emit(
                "task_reject",
                TaskRejectPayload(
                    task_id=data.get("task_id", "unknown"),
                    attempt=data.get("attempt", 0),
                    reason="worker initializing",
                ).model_dump(),
                namespace="/ws/node",
            )
        except Exception:
            pass
        return

    try:
        offer = TaskOfferPayload.model_validate(data)
    except Exception as e:
        logger.error(f"Невалидный payload задачи: {e}")
        return

    should_accept, reject_reason = _should_accept_job()
    if not should_accept:
        try:
            await sio.emit(
                "task_reject",
                TaskRejectPayload(
                    task_id=offer.task_id,
                    attempt=offer.attempt,
                    reason=reject_reason or "cpu saturated",
                ).model_dump(),
                namespace="/ws/node",
            )
        except Exception:
            pass
        return

    with _socket_state_lock:
        _active_jobs += 1
        _running_tasks.add(offer.task_id)

    try:
        await sio.emit(
            "task_accept",
            TaskAcceptPayload(
                task_id=offer.task_id, attempt=offer.attempt
            ).model_dump(),
            namespace="/ws/node",
        )
    except Exception as e:
        with _socket_state_lock:
            _active_jobs = max(0, _active_jobs - 1)
            _running_tasks.discard(offer.task_id)
        logger.error(f"Не удалось отправить task_accept: {e}")
        return

    logger.info(f"Принята задача {offer.task_id} (модель: {offer.model})")
    offer_queue.put(offer)


@sio.on("task_cancel", namespace="/ws/node")
async def on_task_cancel(data: Dict[str, Any]):
    task_id = data.get("task_id")
    if task_id:
        with _cancelled_lock:
            _cancelled_tasks.add(task_id)
        logger.info(f"Запрос отмены задачи {task_id}")


async def _bridge_worker_output(loop: asyncio.AbstractEventLoop):
    """Читает из out_queue и шлёт progress/result/failed в сокет. Работает в потоке сокета."""
    global _active_jobs, _running_jobs
    executor = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    while not _shutdown_event.is_set():
        try:
            item: Tuple[str, Dict[str, Any]] = await loop.run_in_executor(
                executor, out_queue.get
            )
        except Exception:
            break
        if item is None:
            break
        kind, payload = item
        task_id = payload.get("task_id")

        if kind == "progress":
            try:
                await sio.emit("task_progress", payload, namespace="/ws/node")
            except Exception:
                pass
        elif kind == "result":
            with _socket_state_lock:
                _active_jobs = max(0, _active_jobs - 1)
                _running_jobs = max(0, _running_jobs - 1)
                _running_tasks.discard(task_id)
            with _cancelled_lock:
                _cancelled_tasks.discard(task_id)

            import sys

            payload_size = sys.getsizeof(str(payload))
            logger.info(
                f"Отправка результата {task_id} размером {payload_size / 1024:.1f}KB"
            )
            success = await _emit_with_ack("task_result", payload)
            if success:
                logger.info(f"Задача {task_id} успешно завершена и подтверждена")
            else:
                with _pending_results_lock:
                    _pending_results.append({**payload, "_event": "task_result"})
                if not sio.connected:
                    logger.info(
                        f"Задача {task_id} завершена, результат в буфере (нет соединения)"
                    )
                else:
                    logger.warn(
                        f"Задача {task_id} завершена, ACK не получен, результат в буфере"
                    )
        elif kind == "failed":
            with _socket_state_lock:
                _active_jobs = max(0, _active_jobs - 1)
                _running_jobs = max(0, _running_jobs - 1)
                _running_tasks.discard(task_id)
            with _cancelled_lock:
                _cancelled_tasks.discard(task_id)
            await _emit_with_ack("task_failed", payload)


def _build_connect_url(base_url: str, token: str, node_id: str) -> str:
    parsed = urlparse(base_url)
    query = urlencode({"token": token, "nodeId": node_id})
    return urlunparse(parsed._replace(query=query))


async def _socket_loop():
    """Событийный цикл сокета: только IO и heartbeat. Обработка задач в другом потоке."""
    url = _build_connect_url(config.MASTER_WS_URL, config.NODE_TOKEN, NODE_ID)
    logger.info(f"Подключение к Master: {config.MASTER_WS_URL}")

    asyncio.create_task(_send_heartbeat())
    asyncio.create_task(_bridge_worker_output(asyncio.get_event_loop()))

    await sio.connect(
        url,
        namespaces=["/ws/node"],
        socketio_path="socket.io",
    )
    await asyncio.get_event_loop().run_in_executor(None, _shutdown_event.wait)
    await sio.disconnect()


async def _process_task(offer: TaskOfferPayload):
    """Обрабатывает одну задачу."""
    global _running_jobs

    async def progress_cb(pct: float, stage: str, **kwargs: Any):
        if _is_cancelled(offer.task_id):
            raise asyncio.CancelledError()
        p = TaskProgressPayload(
            task_id=offer.task_id,
            attempt=offer.attempt,
            progress_pct=pct,
            stage=stage,
            duration_seconds=kwargs.get("duration_seconds"),
        )
        out_queue.put(("progress", p.model_dump(exclude_none=True)))

    try:
        with _socket_state_lock:
            _running_jobs += 1
        result = await execute_transcription(
            audio_url=offer.audio_url,
            punctuation_mode=offer.punctuation_mode,
            model=offer.model,
            diarization_enabled=offer.diarization_enabled,
            speaker_mode=offer.speaker_mode,
            num_speakers=offer.num_speakers,
            max_speakers=offer.max_speakers,
            progress_callback=progress_cb,
        )
        logger.info(
            f"Задача {offer.task_id}: транскрипция завершена, "
            f"text_len={result['text_length']}, processing_time={result['processing_time']}s"
        )
        res = TaskResultPayload(
            task_id=offer.task_id,
            attempt=offer.attempt,
            transcript_text=result["transcript_text"],
            text_length=result["text_length"],
            processing_time=result["processing_time"],
            duration_seconds=result.get("duration_seconds"),
            extended_result=result["extended_result"],
        )
        logger.info(f"Задача {offer.task_id}: отправка результата на Master...")
        out_queue.put(("result", res.model_dump()))
    except asyncio.CancelledError:
        fail = TaskFailedPayload(
            task_id=offer.task_id,
            attempt=offer.attempt,
            error="Task cancelled",
        )
        out_queue.put(("failed", fail.model_dump()))
    except aiohttp.ClientResponseError as e:
        if e.status == 404:
            msg = (
                "Аудиофайл задачи недоступен (404). "
                "Возможно, задача уже обработана или файл удалён на мастер-ноде."
            )
        else:
            msg = f"Ошибка загрузки аудио: {e.status} {e.message}"
        logger.error(f"Задача {offer.task_id}: {msg}")
        out_queue.put(
            (
                "failed",
                TaskFailedPayload(
                    task_id=offer.task_id,
                    attempt=offer.attempt,
                    error=msg,
                ).model_dump(),
            )
        )
    except Exception as e:
        logger.error(
            f"Ошибка при выполнении задачи {offer.task_id}: {e}", exc_info=True
        )
        fail = TaskFailedPayload(
            task_id=offer.task_id,
            attempt=offer.attempt,
            error=str(e),
        )
        out_queue.put(("failed", fail.model_dump()))
    finally:
        with _socket_state_lock:
            _running_jobs = max(0, _running_jobs - 1)


async def worker_coro():
    """Основная корутина воркера."""
    await preload_models()
    limits = get_runtime_limits()
    max_workers = limits.get("max_concurrent_jobs", config.CONCURRENT_TASKS)
    logger.info(
        f"Worker ready: модели загружены, приём задач открыт, max_workers={max_workers}"
    )
    _worker_ready.set()

    thread_pool = concurrent.futures.ThreadPoolExecutor(max_workers=max_workers)
    task_futures: Set[concurrent.futures.Future] = set()

    while not _shutdown_event.is_set():
        try:
            offer = offer_queue.get_nowait()
        except queue.Empty:
            await asyncio.sleep(0.1)
            continue
        if offer is None:
            break
        logger.info(f"Воркер забрал задачу {offer.task_id} из очереди, запуск...")
        future = thread_pool.submit(asyncio.run, _process_task(offer))
        task_futures.add(future)
        future.add_done_callback(task_futures.discard)

    for f in concurrent.futures.as_completed(task_futures):
        try:
            f.result()
        except Exception:
            pass


def _worker_loop():
    """Поток воркера: запускает worker_coro."""
    _worker_ready.clear()
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        loop.run_until_complete(worker_coro())
    finally:
        loop.run_until_complete(close_models())
        loop.close()


def main():
    logger.info(f"Запуск Worker Node {NODE_ID}...")
    config.validate_runtime_security()
    init_torch()
    run_preflight_check(config)

    socket_thread = threading.Thread(
        target=lambda: asyncio.run(_socket_loop()), daemon=False
    )
    worker_thread = threading.Thread(target=_worker_loop, daemon=False)

    socket_thread.start()
    worker_thread.start()

    try:
        _shutdown_event.wait()
    except KeyboardInterrupt:
        pass
    finally:
        offer_queue.put(None)
        out_queue.put(None)
        worker_thread.join(timeout=5)
        socket_thread.join(timeout=5)
        logger.info("Worker Node остановлен")


if __name__ == "__main__":
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, lambda *_: _shutdown_event.set())
        except (ValueError, NotImplementedError):
            pass

    main()
