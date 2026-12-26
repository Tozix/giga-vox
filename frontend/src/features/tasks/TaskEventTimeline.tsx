import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  PlayCircle,
  PlusCircle,
  XCircle,
} from 'lucide-react'
import type { TaskEvent, TaskEventType } from '@/types/api'
import { formatDateTime, getTaskEventLabel } from '@/utils/format'

interface TaskEventTimelineProps {
  events: TaskEvent[]
}

function getEventIcon(type: TaskEventType) {
  switch (type) {
    case 'CREATED':
      return { Icon: PlusCircle, tone: 'text-muted-foreground bg-surface-raised border-border' }
    case 'ASSIGNED':
      return { Icon: PlayCircle, tone: 'text-info bg-info-soft border-info/30' }
    case 'REASSIGNED':
      return { Icon: ArrowRightLeft, tone: 'text-warning bg-warning-soft border-warning/30' }
    case 'COMPLETED':
      return { Icon: CheckCircle2, tone: 'text-success bg-success-soft border-success/30' }
    case 'FAILED':
      return { Icon: XCircle, tone: 'text-destructive bg-destructive-soft border-destructive/30' }
    case 'LEASE_EXPIRED':
      return { Icon: AlertTriangle, tone: 'text-warning bg-warning-soft border-warning/30' }
  }
}

export function TaskEventTimeline({ events }: TaskEventTimelineProps) {
  if (events.length === 0) {
    return (
      <div className="rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-4 py-3 text-xs text-muted-foreground flex items-center gap-2">
        <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>События жизненного цикла задачи пока не зафиксированы.</span>
      </div>
    )
  }

  return (
    <ol className="relative space-y-3 pl-6 before:content-[''] before:absolute before:left-[11px] before:top-2 before:bottom-2 before:w-px before:bg-border">
      {events.map((evt, idx) => {
        const { Icon, tone } = getEventIcon(evt.eventType)
        return (
          <li key={evt.id ?? `${evt.eventType}-${evt.createdAt}-${idx}`} className="relative">
            <span
              className={[
                'absolute -left-6 top-0.5 w-6 h-6 rounded-full border inline-flex items-center justify-center',
                tone,
              ].join(' ')}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
            </span>

            <div className="rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-3 py-2 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {getTaskEventLabel(evt.eventType)}
                </span>
                <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                  {formatDateTime(evt.createdAt)}
                </span>
              </div>

              {(evt.fromNode || evt.toNode) && (
                <p className="text-xs font-mono text-muted-foreground">
                  {evt.fromNode ? `${evt.fromNode} → ` : ''}
                  {evt.toNode ?? 'очередь'}
                </p>
              )}

              {evt.reason && (
                <p className="text-xs text-muted-foreground break-words">{evt.reason}</p>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
