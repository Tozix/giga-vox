import { Check, Loader2, Radio } from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import type { SseConnectionState } from '@/services/sse'
import type { TaskResponse, TaskStage } from '@/types/api'
import { getStageLabel } from '@/utils/format'

interface StageItem {
  id: string
  label: string
  matches: TaskStage[]
}

interface StageStepperProps {
  task: TaskResponse
  uploadProgress: number | null
  diarizationEnabled: boolean
  sseState: SseConnectionState
  onReset: () => void
}

function resolveStageIndex(
  task: TaskResponse,
  stages: StageItem[],
  uploadProgress: number | null,
): number {
  if (task.status === 'COMPLETED') return stages.length - 1
  if (uploadProgress !== null && uploadProgress < 100) return 0
  if (task.status === 'PENDING') return 0
  const stage = task.lastStage
  if (!stage) return 1
  const found = stages.findIndex((s) => s.matches.includes(stage))
  return found === -1 ? 1 : found
}

export function StageStepper({
  task,
  uploadProgress,
  diarizationEnabled,
  sseState,
  onReset,
}: StageStepperProps) {
  const stages: StageItem[] = [
    { id: 'upload', label: 'Загрузка', matches: ['downloading'] },
    { id: 'convert', label: 'Конвертация', matches: ['converting'] },
    { id: 'vad', label: 'VAD', matches: ['vad'] },
    ...(diarizationEnabled
      ? [{ id: 'diarization', label: 'Диаризация', matches: ['diarization'] }]
      : []),
    { id: 'asr', label: 'Распознавание', matches: ['transcribing', 'saving_result'] },
    { id: 'done', label: 'Готово', matches: [] },
  ]

  const activeIdx = resolveStageIndex(task, stages, uploadProgress)
  const rawPct =
    uploadProgress !== null && uploadProgress < 100
      ? Math.round(uploadProgress * 0.15)
      : task.progressPct != null
        ? Math.round(task.progressPct)
        : task.status === 'PROCESSING'
          ? Math.max(12, Math.round((activeIdx / (stages.length - 1)) * 100))
          : 5
  const progressPct = Math.min(99, Math.max(0, rawPct))

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <Loader2
            className="w-4 h-4 text-primary animate-spin motion-reduce:animate-none shrink-0"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground truncate">
              {getStageLabel(task.lastStage)}
            </h3>
            <p className="text-xs font-mono text-muted-foreground truncate">
              ID: {task.taskId.slice(0, 12)}
              {task.assignedNodeId ? ` · узел ${task.assignedNodeId}` : ' · в очереди'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant={sseState === 'open' ? 'success' : 'neutral'} icon={<Radio className="w-3 h-3" />}>
            {sseState === 'open' ? 'SSE Live' : 'Polling'}
          </Badge>
          <span className="text-sm font-mono font-semibold text-primary tabular-nums">
            {progressPct}%
          </span>
          <Button variant="ghost" size="sm" onClick={onReset}>
            Новая задача
          </Button>
        </div>
      </div>

      {/* Progress track */}
      <div
        role="progressbar"
        aria-valuenow={progressPct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Прогресс транскрибации"
        className="h-2 rounded-full bg-surface-raised overflow-hidden mb-5"
      >
        <div
          className="h-full bg-primary rounded-full transition-[width] duration-300"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Steps */}
      <ol className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {stages.map((stage, idx) => {
          const isCompleted = idx < activeIdx
          const isCurrent = idx === activeIdx
          return (
            <li
              key={stage.id}
              className={[
                'flex items-center gap-2 px-2.5 py-2 rounded-[var(--radius-sm)] border text-xs font-medium min-w-0',
                isCompleted
                  ? 'bg-success-soft/60 border-success/30 text-success'
                  : isCurrent
                    ? 'bg-primary-soft border-primary/40 text-primary'
                    : 'bg-surface-subtle border-border text-muted-foreground',
              ].join(' ')}
            >
              <span
                className={[
                  'w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0 text-[11px] font-mono tabular-nums',
                  isCompleted
                    ? 'bg-success text-primary-foreground'
                    : isCurrent
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-surface-raised text-muted-foreground',
                ].join(' ')}
              >
                {isCompleted ? <Check className="w-3 h-3" aria-hidden="true" /> : idx + 1}
              </span>
              <span className="truncate">{stage.label}</span>
            </li>
          )
        })}
      </ol>
    </Card>
  )
}
