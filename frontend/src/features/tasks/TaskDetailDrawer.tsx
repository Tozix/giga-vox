import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, RefreshCw } from 'lucide-react'
import { Badge, Button, Drawer, Skeleton, useToast } from '@/components/ui'
import { apiService, extractApiError } from '@/services/api'
import type { TaskResponse } from '@/types/api'
import {
  formatDateTime,
  formatDuration,
  formatFileSize,
  formatRtf,
  getModelDisplayName,
  getStageLabel,
  getStatusLabel,
} from '@/utils/format'
import { TranscriptResultPanel } from '@/features/transcription/TranscriptResultPanel'
import { TaskEventTimeline } from './TaskEventTimeline'

interface TaskDetailDrawerProps {
  taskId: string | null
  initialTask?: TaskResponse | null
  onClose: () => void
}

function statusVariant(status: TaskResponse['status']) {
  switch (status) {
    case 'COMPLETED':
      return 'success' as const
    case 'PROCESSING':
      return 'info' as const
    case 'PENDING':
      return 'warning' as const
    case 'FAILED':
      return 'destructive' as const
  }
}

export function TaskDetailDrawer({ taskId, initialTask, onClose }: TaskDetailDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()

  const taskQuery = useQuery({
    queryKey: ['tasks', 'detail', taskId],
    queryFn: () => apiService.getTask(taskId!),
    enabled: Boolean(taskId),
    initialData: initialTask ?? undefined,
    refetchInterval: (query) => {
      const st = query.state.data?.status
      return st === 'PENDING' || st === 'PROCESSING' ? 2500 : false
    },
  })

  const retryMutation = useMutation({
    mutationFn: (id: string) => apiService.retryTask(id),
    onSuccess: (updated) => {
      queryClient.setQueryData(['tasks', 'detail', updated.taskId], updated)
      void queryClient.invalidateQueries({ queryKey: ['tasks'] })
      toast.success('Задача возвращена в очередь')
    },
    onError: (err) => {
      toast.error('Не удалось повторить задачу', extractApiError(err))
    },
  })

  const task = taskQuery.data

  return (
    <Drawer
      open={Boolean(taskId)}
      onClose={onClose}
      title="Детали задачи"
      subtitle={taskId ?? undefined}
      headerExtra={
        task && (
          <Badge variant={statusVariant(task.status)} dot>
            {getStatusLabel(task.status)}
          </Badge>
        )
      }
    >
      {taskQuery.isLoading && !task ? (
        <div className="space-y-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : taskQuery.isError && !task ? (
        <div
          role="alert"
          className="rounded-[var(--radius-sm)] border border-destructive/40 bg-destructive-soft p-4 text-sm text-destructive"
        >
          {extractApiError(taskQuery.error, 'Не удалось загрузить задачу')}
        </div>
      ) : task ? (
        <div className="space-y-6">
          {/* Metadata strip */}
          <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3 rounded-[var(--radius-sm)] border border-border bg-surface-subtle p-3.5 text-xs">
            <div>
              <dt className="text-muted-foreground">Создана</dt>
              <dd className="font-mono tabular-nums text-foreground mt-0.5">
                {formatDateTime(task.createdAt)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Модель</dt>
              <dd className="font-medium text-foreground mt-0.5">
                {getModelDisplayName(
                  task.extendedResult?.model_resolved ?? task.taskParams?.model ?? 'v4_rnnt',
                )}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Воркер</dt>
              <dd className="font-mono text-foreground mt-0.5 truncate">
                {task.assignedNodeId || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Длительность</dt>
              <dd className="font-mono tabular-nums text-foreground mt-0.5">
                {formatDuration(task.durationSeconds)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Обработка / RTF</dt>
              <dd className="font-mono tabular-nums text-foreground mt-0.5">
                {task.processingTime != null ? `${task.processingTime.toFixed(2)}\u00A0с` : '—'} ·{' '}
                {formatRtf(task.processingTime, task.durationSeconds)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Размер / Этап</dt>
              <dd className="font-mono tabular-nums text-foreground mt-0.5 truncate">
                {task.fileSize ? formatFileSize(task.fileSize) : getStageLabel(task.lastStage)}
              </dd>
            </div>
          </dl>

          {/* Error + Retry */}
          {task.status === 'FAILED' && (
            <div
              role="alert"
              className="rounded-[var(--radius-sm)] border border-destructive/40 bg-destructive-soft p-4 flex flex-wrap items-start justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 text-destructive mt-0.5 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground">Причина ошибки</p>
                  <p className="text-xs text-destructive mt-1 break-words">
                    {task.errorMessage || 'Неизвестная ошибка обработки'}
                  </p>
                </div>
              </div>
              <Button
                variant="secondary"
                size="sm"
                loading={retryMutation.isPending}
                onClick={() => retryMutation.mutate(task.taskId)}
                leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
              >
                Повторить
              </Button>
            </div>
          )}

          {/* Transcript result */}
          {task.status === 'COMPLETED' && <TranscriptResultPanel task={task} compact />}

          {/* TaskEvent timeline */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-foreground">
              История событий (TaskEvent)
            </h3>
            <TaskEventTimeline events={task.events ?? []} />
          </section>
        </div>
      ) : null}
    </Drawer>
  )
}
