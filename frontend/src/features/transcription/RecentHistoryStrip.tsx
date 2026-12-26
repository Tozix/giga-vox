import { ArrowRight, Clock, FileAudio, History } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Badge, Card, CardHeader, EmptyState, Skeleton } from '@/components/ui'
import type { TaskResponse } from '@/types/api'
import { formatDuration, formatRelativeTime, getStatusLabel } from '@/utils/format'

interface RecentHistoryStripProps {
  tasks: TaskResponse[]
  isLoading: boolean
  activeTaskId: string | null
  onSelectTask: (task: TaskResponse) => void
}

function statusBadgeVariant(status: TaskResponse['status']) {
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

export function RecentHistoryStrip({
  tasks,
  isLoading,
  activeTaskId,
  onSelectTask,
}: RecentHistoryStripProps) {
  return (
    <Card padding="md">
      <CardHeader
        title="Недавние транскрибации"
        description="Быстрый доступ к последним расшифровкам"
        action={
          <Link
            to="/tasks"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline underline-offset-4"
          >
            Все задачи
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        }
      />

      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-22 w-full" />
          ))}
        </div>
      ) : tasks.length === 0 ? (
        <EmptyState
          compact
          icon={<History className="w-5 h-5" />}
          title="История пока пуста"
          description="Загрузите аудиофайл или укажите URL выше — результат появится здесь."
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {tasks.slice(0, 6).map((item) => {
            const selected = item.taskId === activeTaskId
            const preview =
              item.transcriptText?.trim() ||
              item.errorMessage ||
              (item.audioUrl ? item.audioUrl : `Задача ${item.taskId.slice(0, 8)}`)

            return (
              <button
                key={item.taskId}
                type="button"
                onClick={() => onSelectTask(item)}
                className={[
                  'text-left rounded-[var(--radius-sm)] border p-3 transition-colors duration-150 cursor-pointer min-w-0 space-y-2',
                  selected
                    ? 'border-primary bg-primary-soft/45'
                    : 'border-border bg-surface-subtle hover:border-border-strong',
                ].join(' ')}
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge variant={statusBadgeVariant(item.status)} dot>
                    {getStatusLabel(item.status)}
                  </Badge>
                  <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                    {formatRelativeTime(item.createdAt)}
                  </span>
                </div>

                <p className="text-xs text-foreground line-clamp-2 leading-relaxed break-words">
                  {preview}
                </p>

                <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-muted-foreground tabular-nums">
                  <span className="inline-flex items-center gap-1 truncate">
                    <FileAudio className="w-3 h-3 shrink-0" aria-hidden="true" />
                    {item.taskId.slice(0, 8)}
                  </span>
                  {item.durationSeconds != null && item.durationSeconds > 0 && (
                    <span className="inline-flex items-center gap-1 shrink-0">
                      <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                      {formatDuration(item.durationSeconds)}
                    </span>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      )}
    </Card>
  )
}
