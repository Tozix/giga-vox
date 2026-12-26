import { Clock, Cpu, HardDrive, Layers, Users } from 'lucide-react'
import { Badge, Card } from '@/components/ui'
import type { WorkerNode, WorkerQueueState } from '@/types/api'
import {
  formatRelativeTime,
  formatUptime,
  getModelDisplayName,
  getWorkerDiarizationReasonLabel,
} from '@/utils/format'

interface WorkerCardProps {
  worker: WorkerNode
  queueState?: WorkerQueueState
}

export function WorkerCard({ worker, queueState }: WorkerCardProps) {
  const isOnline = worker.status === 'ONLINE'
  const caps = queueState?.capabilities ?? worker.capabilities ?? null
  const metrics = worker.metrics ?? null

  const activeJobs = queueState?.activeJobs ?? metrics?.active_jobs ?? worker.activeJobs
  const maxJobs =
    caps?.max_concurrent_jobs ??
    metrics?.max_concurrent_jobs ??
    queueState?.maxQueue ??
    worker.maxQueue ??
    1
  const cpuCores = queueState?.cpuCores ?? metrics?.cpu_cores ?? worker.capacityCpu
  const onnxThreads = queueState?.onnxThreads ?? metrics?.onnx_threads ?? null
  const memRssMb = queueState?.memRssMb ?? metrics?.mem_rss_mb ?? null
  const memTotalMb = queueState?.memTotalMb ?? metrics?.mem_total_mb ?? worker.capacityMemMb
  const memPct =
    queueState?.memPct ??
    metrics?.mem_pct ??
    (memRssMb != null && memTotalMb ? (memRssMb / memTotalMb) * 100 : null)
  const version = queueState?.version ?? worker.version ?? '—'
  const runningTaskIds = queueState?.runningTaskIds ?? []

  const slotPct = maxJobs > 0 ? Math.min(100, Math.round((activeJobs / maxJobs) * 100)) : 0
  const memClamped = memPct != null ? Math.min(100, Math.max(0, Math.round(memPct))) : 0

  return (
    <Card className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold font-mono text-foreground truncate">
              {worker.nodeId}
            </h3>
            <Badge variant={isOnline ? 'success' : 'neutral'} dot>
              {isOnline ? 'Онлайн' : worker.status === 'DRAINING' ? 'Дренаж' : 'Офлайн'}
            </Badge>
          </div>
          <p className="text-xs font-mono text-muted-foreground mt-0.5 tabular-nums">
            v{version}
            {metrics?.uptime_sec != null ? ` · аптайм ${formatUptime(metrics.uptime_sec)}` : ''}
          </p>
        </div>

        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums shrink-0">
          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
          {formatRelativeTime(queueState?.lastSeenAt ?? worker.lastSeenAt)}
        </span>
      </div>

      {/* Capabilities badges */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="primary">
          {getModelDisplayName(caps?.default_model ?? 'v4_rnnt')}
        </Badge>
        <Badge variant="neutral">CPU-only</Badge>
        {caps?.vad && <Badge variant="neutral">Silero VAD</Badge>}
        <Badge
          variant={caps?.diarization ? 'success' : 'neutral'}
          icon={<Users className="w-3 h-3" />}
          title={getWorkerDiarizationReasonLabel(caps?.diarization_reason)}
        >
          {caps?.diarization ? 'Диаризация ON' : 'Диаризация OFF'}
        </Badge>
      </div>

      {/* Metrics grid */}
      <div className="space-y-3 pt-2 border-t border-border">
        {/* Slots */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs tabular-nums">
            <span className="text-muted-foreground inline-flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5" aria-hidden="true" />
              Активные слоты
            </span>
            <span className="font-mono font-medium text-foreground">
              {activeJobs} / {maxJobs}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-surface-raised overflow-hidden">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-200"
              style={{ width: `${slotPct}%` }}
            />
          </div>
        </div>

        {/* RAM */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs tabular-nums">
            <span className="text-muted-foreground inline-flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5" aria-hidden="true" />
              Память (RSS)
            </span>
            <span className="font-mono font-medium text-foreground">
              {memRssMb != null && memTotalMb != null
                ? `${Math.round(memRssMb)} / ${Math.round(memTotalMb)}\u00A0МБ (${memClamped}%)`
                : memTotalMb != null
                  ? `лимит ${Math.round(memTotalMb)}\u00A0МБ`
                  : '—'}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-surface-raised overflow-hidden">
            <div
              className={[
                'h-full rounded-full transition-[width] duration-200',
                memClamped >= 80 ? 'bg-destructive' : memClamped >= 60 ? 'bg-warning' : 'bg-info',
              ].join(' ')}
              style={{ width: `${memClamped}%` }}
            />
          </div>
        </div>

        {/* CPU */}
        <div className="flex items-center justify-between text-xs tabular-nums">
          <span className="text-muted-foreground inline-flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
            CPU / ONNX потоки
          </span>
          <span className="font-mono font-medium text-foreground">
            {cpuCores != null ? `${cpuCores} ядер` : '—'}
            {onnxThreads != null ? ` · ${onnxThreads} потоков` : ''}
          </span>
        </div>
      </div>

      {/* Running tasks */}
      {runningTaskIds.length > 0 && (
        <div className="pt-2 border-t border-border space-y-1.5">
          <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
            Выполняются сейчас
          </p>
          <div className="flex flex-wrap gap-1.5">
            {runningTaskIds.map((id) => (
              <span
                key={id}
                className="text-xs font-mono px-2 py-0.5 rounded-[6px] bg-info-soft text-info border border-info/30"
              >
                {id.slice(0, 8)}
              </span>
            ))}
          </div>
        </div>
      )}
    </Card>
  )
}
