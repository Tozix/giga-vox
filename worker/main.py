"""
Worker Node — точка входа (Socket.IO).

Запуск: python main.py

Воркер подключается к Master (Node.js backend) по Socket.IO,
принимает задачи на транскрибацию и возвращает результат.
"""
from __future__ import annotations

import asyncio
import os
import signal
import uuid
from typing import Any, Dict
from urllib.parse import urlencode, urlparse, urlunparse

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
)
from services.task_executor import (
    init_torch,
    preload_models,
    close_models,
    execute_transcription,
)

config = Config()
logger = NestLogger(name="WorkerNode", level=config.LOG_LEVEL, context="WorkerNode")

NODE_ID = config.NODE_ID or f"worker-{uuid.uuid4().hex[:8]}"

# Состояние ноды
_active_jobs = 0
_active_lock = asyncio.Lock()
_running_tasks: Dict[str, asyncio.Task] = {}
_shutdown_event = asyncio.Event()

# Socket.io клиент
sio = socketio.AsyncClient(
    reconnection=True,
    reconnection_attempts=0,
    reconnection_delay=5,
    logger=False,
    engineio_logger=False,
)

def _resource_snapshot() -> ResourceSnapshot:
    """Создает снимок текущих ресурсов ноды."""
    mem = psutil.virtual_memory()
    return ResourceSnapshot(
        cpu_cores=config.NODE_CPU_LIMIT_CORES or os.cpu_count() or 1,
        mem_total_mb=config.NODE_MEM_LIMIT_MB or (mem.total // (1024 * 1024)),
        mem_available_mb=mem.available // (1024 * 1024),
        active_jobs=_active_jobs,
        max_queue=config.NODE_MAX_QUEUE,
    )

async def _send_heartbeat():
    """Фоновая задача для отправки heartbeat."""
    while not _shutdown_event.is_set():
        if sio.connected:
            try:
                snapshot = _resource_snapshot()
                payload = HeartbeatPayload(
                    resources=snapshot,
                    running_tasks=list(_running_tasks.keys()),
                )
                await sio.emit("heartbeat", payload.model_dump(), namespace="/ws/node")
            except Exception as e:
                logger.warn(f"Ошибка отправки heartbeat: {e}")
        await asyncio.sleep(config.HEARTBEAT_INTERVAL_SEC)

@sio.event(namespace="/ws/node")
async def connect():
    logger.info(f"Подключено к Master (NodeID: {NODE_ID})")

@sio.event(namespace="/ws/node")
async def disconnect():
    logger.warn("Соединение с Master разорвано")

@sio.on("task_offer", namespace="/ws/node")
async def on_task_offer(data: Dict[str, Any]):
    """Обработка предложения новой задачи."""
    global _active_jobs
    try:
        offer = TaskOfferPayload.model_validate(data)
    except Exception as e:
        logger.error(f"Невалидный payload задачи: {e}")
        return

    async with _active_lock:
        if _active_jobs >= config.NODE_MAX_QUEUE:
            logger.warn(f"Задача {offer.task_id} отклонена: очередь полна")
            # Master сам поймет по heartbeat или таймауту, 
            # но можно добавить явный reject если нужно в gateway
            return

        _active_jobs += 1

    logger.info(f"Принята задача {offer.task_id} (модель: {offer.model})")
    
    # Запускаем задачу в фоне
    task = asyncio.create_task(_run_task(offer))
    _running_tasks[offer.task_id] = task
    task.add_done_callback(lambda _: _running_tasks.pop(offer.task_id, None))

async def _run_task(offer: TaskOfferPayload):
    """Выполнение транскрибации."""
    global _active_jobs
    try:
        async def progress_cb(pct: float, stage: str):
            p = TaskProgressPayload(
                task_id=offer.task_id, attempt=offer.attempt,
                progress_pct=pct, stage=stage,
            )
            try:
                await sio.emit("task_progress", p.model_dump(), namespace="/ws/node")
            except Exception:
                pass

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

        res = TaskResultPayload(
            task_id=offer.task_id,
            attempt=offer.attempt,
            transcript_text=result["transcript_text"],
            text_length=result["text_length"],
            processing_time=result["processing_time"],
            duration_seconds=result.get("duration_seconds"),
            extended_result=result["extended_result"],
        )
        await sio.emit("task_result", res.model_dump(), namespace="/ws/node")
        logger.info(f"Задача {offer.task_id} успешно завершена")

    except Exception as e:
        logger.error(f"Ошибка при выполнении задачи {offer.task_id}: {e}", exc_info=True)
        fail = TaskFailedPayload(
            task_id=offer.task_id, attempt=offer.attempt, error=str(e),
        )
        try:
            await sio.emit("task_failed", fail.model_dump(), namespace="/ws/node")
        except Exception:
            pass
    finally:
        async with _active_lock:
            _active_jobs = max(0, _active_jobs - 1)

@sio.on("task_cancel", namespace="/ws/node")
async def on_task_cancel(data: Dict[str, Any]):
    """Отмена текущей задачи."""
    task_id = data.get("task_id")
    if not task_id:
        return
        
    task = _running_tasks.get(task_id)
    if task and not task.done():
        task.cancel()
        logger.info(f"Задача {task_id} отменена по запросу Master")

def _build_connect_url(base_url: str, token: str, node_id: str) -> str:
    """Добавляет token и nodeId как query-параметры к URL Master."""
    parsed = urlparse(base_url)
    query = urlencode({"token": token, "nodeId": node_id})
    return urlunparse(parsed._replace(query=query))

async def main():
    logger.info(f"Запуск Worker Node {NODE_ID}...")
    init_torch()
    await preload_models()

    url = _build_connect_url(config.MASTER_WS_URL, config.NODE_TOKEN, NODE_ID)
    logger.info(f"Подключение к Master: {config.MASTER_WS_URL}")

    asyncio.create_task(_send_heartbeat())

    try:
        await sio.connect(
            url,
            namespaces=["/ws/node"],
            socketio_path="socket.io",
        )
        await _shutdown_event.wait()
    except Exception as e:
        logger.error(f"Критическая ошибка: {e}")
    finally:
        for t in list(_running_tasks.values()):
            t.cancel()
        await sio.disconnect()
        await close_models()
        logger.info("Worker Node остановлен")

if __name__ == "__main__":
    # Обработка сигналов завершения
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _shutdown_event.set)
        except NotImplementedError:
            # На Windows add_signal_handler может не работать
            pass
            
    try:
        loop.run_until_complete(main())
    finally:
        loop.close()
