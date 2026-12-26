import { Cpu, Radio, Users } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Badge, Skeleton } from '@/components/ui'
import type { ClusterCapabilitiesResponse } from '@/types/api'

interface ClusterStatusIndicatorProps {
  capabilities: ClusterCapabilitiesResponse | undefined
  isLoading: boolean
  isError: boolean
  compact?: boolean
}

export function ClusterStatusIndicator({
  capabilities,
  isLoading,
  isError,
  compact = false,
}: ClusterStatusIndicatorProps) {
  if (isLoading) {
    return (
      <div className="p-3 rounded-[var(--radius-sm)] bg-surface border border-border space-y-2">
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-4 w-32" />
      </div>
    )
  }

  if (isError || !capabilities) {
    return (
      <Link
        to="/monitoring"
        className="block p-3 rounded-[var(--radius-sm)] bg-surface border border-destructive/40 hover:border-destructive transition-colors"
      >
        <div className="flex items-center gap-2 text-xs font-medium text-destructive">
          <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Нет связи с кластером</span>
        </div>
      </Link>
    )
  }

  const hasWorkers = capabilities.onlineWorkers > 0

  if (compact) {
    return (
      <Link
        to="/monitoring"
        aria-label="Статус кластера воркеров"
        className="inline-flex items-center gap-2 px-2.5 h-8 rounded-full border border-border bg-surface text-xs font-medium text-foreground hover:border-border-strong transition-colors"
      >
        <span
          className={[
            'w-2 h-2 rounded-full shrink-0',
            hasWorkers ? 'bg-success' : 'bg-destructive',
          ].join(' ')}
          aria-hidden="true"
        />
        <span className="tabular-nums">
          {capabilities.onlineWorkers} узл. · {capabilities.availableSlots}/{capabilities.totalSlots}
        </span>
      </Link>
    )
  }

  return (
    <Link
      to="/monitoring"
      className="block p-3 rounded-[var(--radius-sm)] bg-surface border border-border hover:border-border-strong transition-colors space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
          <Cpu className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Кластер CPU
        </span>
        <Badge variant={hasWorkers ? 'success' : 'destructive'} dot>
          {hasWorkers ? `${capabilities.onlineWorkers} онлайн` : 'Нет узлов'}
        </Badge>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-[6px] bg-surface-subtle px-2 py-1.5 border border-border/60">
          <div className="text-[11px] text-muted-foreground">Свободно</div>
          <div className="font-mono font-semibold text-foreground tabular-nums mt-0.5">
            {capabilities.availableSlots}/{capabilities.totalSlots}
          </div>
        </div>
        <div className="rounded-[6px] bg-surface-subtle px-2 py-1.5 border border-border/60">
          <div className="text-[11px] text-muted-foreground flex items-center gap-1">
            <Users className="w-3 h-3 shrink-0" aria-hidden="true" />
            Диар.
          </div>
          <div
            className={[
              'font-semibold mt-0.5',
              capabilities.diarizationAvailable ? 'text-success' : 'text-muted-foreground',
            ].join(' ')}
          >
            {capabilities.diarizationAvailable ? 'Доступна' : 'Выкл'}
          </div>
        </div>
      </div>
    </Link>
  )
}
