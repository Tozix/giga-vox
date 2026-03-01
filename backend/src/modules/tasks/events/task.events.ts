/**
 * Имена событий планировщика задач (EventEmitter).
 */
export const TASK_CREATED = 'task.created';
export const TASK_LEASE_EXPIRED = 'task.leaseExpired';
export const WORKERS_CONNECTED = 'workers.connected';
export const WORKERS_DISCONNECT = 'workers.disconnect';

export interface TaskCreatedPayload {
  taskId: string;
}

export interface WorkersDisconnectPayload {
  nodeId: string;
}
