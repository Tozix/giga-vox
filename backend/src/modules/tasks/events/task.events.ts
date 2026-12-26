import type { TaskEventType, TaskStatus } from '@prisma/client';

/**
 * Имена событий планировщика задач и SSE-потока (EventEmitter).
 */
export const TASK_CREATED = 'task.created';
export const TASK_LEASE_EXPIRED = 'task.leaseExpired';
export const WORKERS_CONNECTED = 'workers.connected';
export const WORKERS_DISCONNECT = 'workers.disconnect';

export const SSE_TASK_UPDATED = 'sse.task.updated';
export const SSE_TASK_EVENT = 'sse.task.event';
export const SSE_WORKERS_UPDATED = 'sse.workers.updated';

export interface TaskCreatedPayload {
  taskId: string;
}

export interface WorkersDisconnectPayload {
  nodeId: string;
}

export interface SseTaskUpdatedData {
  taskId: string;
  status: TaskStatus;
  progressPct: number | null;
  lastStage: string | null;
  assignedNodeId: string | null;
  durationSeconds: number | null;
  errorMessage: string | null;
  updatedAt: string;
}

export interface SseTaskUpdatedEnvelope {
  tokenId: string | null;
  data: SseTaskUpdatedData;
}

export interface SseTaskEventData {
  taskId: string;
  eventType: TaskEventType;
  fromNode: string | null;
  toNode: string | null;
  reason: string | null;
  createdAt: string;
}

export interface SseTaskEventEnvelope {
  tokenId: string | null;
  data: SseTaskEventData;
}

export interface SseWorkersUpdatedData {
  onlineWorkers: number;
  totalSlots: number;
  availableSlots: number;
  diarizationAvailable: boolean;
  diarizationFeatureEnabled: boolean;
}
