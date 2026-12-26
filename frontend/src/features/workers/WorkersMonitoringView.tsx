import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  AlertCircle,
  Cpu,
  Database,
  Layers,
  RefreshCw,
  ServerOff,
  Users,
} from 'lucide-react'
import { Badge, Button, Card, EmptyState, Skeleton } from '@/components/ui'
import { apiService, extractApiError } from '@/services/api'
import { formatNumber, getClusterDiarizationHint } from '@/utils/format'
import { clusterQueryKeys, useClusterCapabilities } from './useClusterCapabilities'
import { WorkerCard } from './WorkerCard'

export function WorkersMonitoringView() {
  const capabilitiesQuery = useClusterCapabilities(true)

  const workersQuery = useQuery({
    queryKey: clusterQueryKeys.workers,
    queryFn: () => apiService.getWorkers(),
    refetchInterval: 8000,
  })

  const queueQuery = useQuery({
    queryKey: clusterQueryKeys.queueState,
    queryFn: () => apiService.getQueueState(),
    refetchInterval: 5000,
  })

  const healthQuery = useQuery({
    queryKey: clusterQueryKeys.health,
    queryFn: () => apiService.getHealth(),
    refetchInterval: 10000,
  })

  const monitoringQuery = useQuery({
    queryKey: ['tasks', 'monitoring'],
    queryFn: () => apiService.getMonitoringSummary(),
    refetchInterval: 6000,
  })

  const queueNodes = queueQuery.data?.nodes
  const queueMap = useMemo(() => {
    const map = new Map<string, NonNullable<typeof queueNodes>[number]>()
    for (const n of queueNodes ?? []) {
      map.set(n.nodeId, n)
    }
    return map
  }, [queueNodes])

  const workers = useMemo(() => {
    const list = workersQuery.data?.data ?? []
    return [...list].sort((a, b) => {
      if (a.status === 'ONLINE' && b.status !== 'ONLINE') return -1
      if (a.status !== 'ONLINE' && b.status === 'ONLINE') return 1
      return a.nodeId.localeCompare(b.nodeId)
    })
  }, [workersQuery.data?.data])

  const caps = capabilitiesQuery.data
  const health = healthQuery.data
  const monStats = monitoringQuery.data?.stats

  const handleRefresh = () => {
    void Promise.all([
      capabilitiesQuery.refetch(),
      workersQuery.refetch(),
      queueQuery.refetch(),
      healthQuery.refetch(),
      monitoringQuery.refetch(),
    ])
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
            Мониторинг воркеров
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Телеметрия CPU-узлов Go / Sherpa-ONNX, память RSS и слоты очереди
          </p>
        </div>

        <div className="flex items-center gap-2">
          {health && (
            <Badge
              variant={health.db === 'up' ? 'success' : 'destructive'}
              icon={<Database className="w-3 h-3" />}
            >
              БД: {health.db === 'up' ? 'OK' : 'Недоступна'}
            </Badge>
          )}
          <Button
            variant="secondary"
            size="sm"
            loading={workersQuery.isFetching && !workersQuery.isLoading}
            onClick={handleRefresh}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Обновить
          </Button>
        </div>
      </div>

      {/* Cluster KPI summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card padding="sm">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Воркеры онлайн</span>
            <Cpu className="w-4 h-4 text-primary" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-foreground">
              {caps ? formatNumber(caps.onlineWorkers) : '—'}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              из {formatNumber(workers.length)} всего
            </span>
          </div>
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Свободные слоты</span>
            <Layers className="w-4 h-4 text-info" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-foreground">
              {caps ? `${caps.availableSlots}/${caps.totalSlots}` : '—'}
            </span>
            <span className="text-xs text-muted-foreground">параллельных задач</span>
          </div>
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Активные задачи</span>
            <Activity className="w-4 h-4 text-warning" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-foreground">
              {monStats ? formatNumber(monStats.processing) : '—'}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              в очереди: {monStats ? formatNumber(monStats.pending) : '—'}
            </span>
          </div>
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Диаризация кластера</span>
            <Users className="w-4 h-4 text-success" aria-hidden="true" />
          </div>
          <div className="mt-2 space-y-1">
            <Badge variant={caps?.diarizationAvailable ? 'success' : 'neutral'} dot>
              {caps?.diarizationAvailable ? 'Доступна' : 'Выключена'}
            </Badge>
            {caps && !caps.diarizationAvailable && (
              <p className="text-[11px] text-muted-foreground leading-snug">
                {getClusterDiarizationHint(caps.diarizationReason, caps.diarizationFeatureEnabled)}
              </p>
            )}
          </div>
        </Card>
      </div>

      {/* Error */}
      {workersQuery.isError && (
        <div
          role="alert"
          className="rounded-[var(--radius-md)] border border-destructive/40 bg-destructive-soft p-4 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-sm text-destructive">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{extractApiError(workersQuery.error, 'Не удалось загрузить список воркеров')}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={handleRefresh}>
            Повторить
          </Button>
        </div>
      )}

      {/* Worker cards */}
      {workersQuery.isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 3 }).map((_, idx) => (
            <Skeleton key={idx} className="h-56 w-full" />
          ))}
        </div>
      ) : workers.length === 0 ? (
        <Card>
          <EmptyState
            icon={<ServerOff className="w-5 h-5" />}
            title="Воркеры ещё не подключались"
            description="Запустите Go-воркер с корректными MASTER_WS_URL и NODE_TOKEN — узел появится здесь автоматически после рукопожатия по /ws/node."
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {workers.map((worker) => (
            <WorkerCard
              key={worker.id}
              worker={worker}
              queueState={queueMap.get(worker.nodeId)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
