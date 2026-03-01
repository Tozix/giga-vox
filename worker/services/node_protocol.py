"""
Pydantic-схемы WebSocket-протокола Master <-> Slave.

Типы сообщений:
  register        slave -> master   регистрация ноды
  register_ack    master -> slave   подтверждение регистрации
  heartbeat       slave -> master   keepalive + resource snapshot
  heartbeat_ack   master -> slave   ответ на heartbeat
  task_offer       master -> slave   предложение задачи
  task_accept     slave -> master   принятие задачи
  task_reject     slave -> master   отклонение (нет ресурсов)
  task_progress   slave -> master   промежуточный прогресс
  task_result     slave -> master   финальный результат
  task_failed     slave -> master   ошибка выполнения
  task_cancel     master -> slave   отмена задачи на ноде
"""
from __future__ import annotations

import time
from datetime import datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class ResourceSnapshot(BaseModel):
    cpu_cores: int = 0
    mem_total_mb: int = 0
    mem_available_mb: int = 0
    active_jobs: int = 0
    max_queue: int = 4


class NodeMessage(BaseModel):
    type: str
    node_id: str = ""
    token: str = ""
    ts: float = Field(default_factory=time.time)
    payload: Dict[str, Any] = Field(default_factory=dict)


# ---------- slave -> master ----------

class RegisterPayload(BaseModel):
    version: str = "1.0.0"
    resources: ResourceSnapshot = Field(default_factory=ResourceSnapshot)


class HeartbeatPayload(BaseModel):
    resources: ResourceSnapshot = Field(default_factory=ResourceSnapshot)
    running_tasks: List[str] = Field(default_factory=list)


class TaskAcceptPayload(BaseModel):
    task_id: str
    attempt: int


class TaskRejectPayload(BaseModel):
    task_id: str
    attempt: int
    reason: str = ""


class TaskProgressPayload(BaseModel):
    task_id: str
    attempt: int
    progress_pct: float = 0.0
    stage: str = ""


class TaskResultPayload(BaseModel):
    task_id: str
    attempt: int
    transcript_text: str = ""
    text_length: int = 0
    processing_time: float = 0.0
    duration_seconds: Optional[float] = None
    extended_result: Dict[str, Any] = Field(default_factory=dict)


class TaskFailedPayload(BaseModel):
    task_id: str
    attempt: int
    error: str = ""


# ---------- master -> slave ----------

class RegisterAckPayload(BaseModel):
    ok: bool = True
    lease_ttl_sec: int = 120
    heartbeat_interval_sec: int = 15


class HeartbeatAckPayload(BaseModel):
    ok: bool = True


class TaskOfferPayload(BaseModel):
    task_id: str
    attempt: int
    lease_ttl_sec: int = 120
    audio_url: Optional[str] = None
    punctuation_mode: str = "basic"
    model: Optional[str] = None
    diarization_enabled: bool = False
    speaker_mode: str = "fixed_2"
    num_speakers: Optional[int] = None
    max_speakers: Optional[int] = None


class TaskCancelPayload(BaseModel):
    task_id: str
    reason: str = ""


# ---------- helpers ----------

MSG_TYPES_FROM_SLAVE = {
    "register", "heartbeat", "task_accept", "task_reject",
    "task_progress", "task_result", "task_failed",
}

MSG_TYPES_FROM_MASTER = {
    "register_ack", "heartbeat_ack", "task_offer", "task_cancel",
}


def build_message(msg_type: str, node_id: str, node_token: str, payload: dict) -> str:
    """Сериализовать сообщение в JSON-строку для отправки по WS."""
    msg = NodeMessage(type=msg_type, node_id=node_id, token=node_token, payload=payload)
    return msg.model_dump_json()


def parse_message(raw: str) -> NodeMessage:
    """Десериализовать входящее WS-сообщение."""
    return NodeMessage.model_validate_json(raw)
