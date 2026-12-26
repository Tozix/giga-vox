import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  Clock,
  FileText,
  Layers,
  RefreshCw,
} from 'lucide-react'
import { Button, Card, CardHeader, EmptyState, Select, Skeleton } from '@/components/ui'
import { apiService, extractApiError } from '@/services/api'
import { formatNumber, formatShortDate } from '@/utils/format'

export function StatisticsView() {
  const [selectedTokenId, setSelectedTokenId] = useState<string>('')

  const statsQuery = useQuery({
    queryKey: ['tasks', 'stats'],
    queryFn: () => apiService.getStats(),
  })

  const tokensQuery = useQuery({
    queryKey: ['admin', 'tokens'],
    queryFn: () => apiService.getTokens(),
  })

  const effectiveTokenId = selectedTokenId || tokensQuery.data?.[0]?.id || ''

  const tokenStatsQuery = useQuery({
    queryKey: ['admin', 'token-stats', effectiveTokenId],
    queryFn: () => apiService.getTokenStatistics(effectiveTokenId),
    enabled: Boolean(effectiveTokenId),
  })

  const stats = statsQuery.data
  const tokenStats = tokenStatsQuery.data

  const successRate = useMemo(() => {
    const total = stats?.total ?? 0
    if (total === 0) return 0
    return Math.round(((stats?.completed ?? 0) / total) * 1000) / 10
  }, [stats])

  const dailyChartData = useMemo(() => {
    return (tokenStats?.daily_statistics ?? []).map((item) => ({
      ...item,
      requests: item.requests ?? 0,
      label: formatShortDate(item.date),
      audio_minutes: Math.round((item.audio_minutes ?? 0) * 10) / 10,
    }))
  }, [tokenStats?.daily_statistics])

  const statusBreakdown = useMemo(() => {
    if (!stats) return []
    return [
      { name: 'Готово', value: stats.completed ?? 0 },
      { name: 'В работе', value: stats.processing ?? 0 },
      { name: 'В очереди', value: stats.pending ?? 0 },
      { name: 'Ошибка', value: stats.failed ?? 0 },
    ]
  }, [stats])

  const tokenOptions = (tokensQuery.data ?? []).map((t) => ({
    value: t.id,
    label: `${t.name || 'Без названия'} (${t.isActive ? 'активен' : 'выкл'})`,
  }))

  const handleRefresh = () => {
    void statsQuery.refetch()
    void tokensQuery.refetch()
    if (effectiveTokenId) void tokenStatsQuery.refetch()
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
            Статистика использования
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Сводные показатели кластера, успешность задач и динамика объёма аудио
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          loading={statsQuery.isFetching && !statsQuery.isLoading}
          onClick={handleRefresh}
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Обновить
        </Button>
      </div>

      {statsQuery.isError && (
        <div
          role="alert"
          className="rounded-[var(--radius-md)] border border-destructive/40 bg-destructive-soft p-4 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-sm text-destructive">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{extractApiError(statsQuery.error, 'Не удалось загрузить статистику')}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={handleRefresh}>
            Повторить
          </Button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card padding="sm">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Всего задач</span>
            <Layers className="w-4 h-4 text-primary" aria-hidden="true" />
          </div>
          {statsQuery.isLoading ? (
            <Skeleton className="h-8 w-20 mt-2" />
          ) : (
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold font-mono tabular-nums text-foreground">
                {formatNumber(stats?.total ?? 0)}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                ошибок: {formatNumber(stats?.failed ?? 0)}
              </span>
            </div>
          )}
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Успешность</span>
            <CheckCircle2 className="w-4 h-4 text-success" aria-hidden="true" />
          </div>
          {statsQuery.isLoading ? (
            <Skeleton className="h-8 w-24 mt-2" />
          ) : (
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold font-mono tabular-nums text-foreground">
                {successRate}%
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {formatNumber(stats?.completed ?? 0)} выполнено
              </span>
            </div>
          )}
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Аудио по токену</span>
            <Clock className="w-4 h-4 text-info" aria-hidden="true" />
          </div>
          {tokenStatsQuery.isLoading ? (
            <Skeleton className="h-8 w-24 mt-2" />
          ) : (
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold font-mono tabular-nums text-foreground">
                {tokenStats
                  ? `${(tokenStats.total_audio_minutes ?? 0).toFixed(1)}\u00A0мин`
                  : '—'}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {tokenStats ? `${formatNumber(tokenStats.total_requests ?? 0)} запр.` : ''}
              </span>
            </div>
          )}
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Распознано символов</span>
            <FileText className="w-4 h-4 text-warning" aria-hidden="true" />
          </div>
          {tokenStatsQuery.isLoading ? (
            <Skeleton className="h-8 w-24 mt-2" />
          ) : (
            <div className="mt-2">
              <span className="text-2xl font-semibold font-mono tabular-nums text-foreground">
                {tokenStats
                  ? formatNumber(
                      tokenStats.total_text_characters ?? tokenStats.total_characters ?? 0,
                    )
                  : '—'}
              </span>
            </div>
          )}
        </Card>
      </div>

      {/* Token selector for daily charts */}
      {tokenOptions.length > 0 && (
        <div className="max-w-sm">
          <Select
            label="Детализация по API-токену"
            value={effectiveTokenId}
            onChange={(e) => setSelectedTokenId(e.target.value)}
            options={tokenOptions}
          />
        </div>
      )}

      {/* Charts grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="lg:col-span-8">
          <CardHeader
            title="Динамика запросов и длительности аудио"
            description="Количество запросов и минут расшифрованного аудио по дням"
          />
          {tokenStatsQuery.isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : dailyChartData.length === 0 ? (
            <EmptyState
              compact
              icon={<BarChart3 className="w-5 h-5" />}
              title="Нет дневной статистики"
              description={
                tokenOptions.length === 0
                  ? 'Создайте API-токен в разделе «API-токены», чтобы отслеживать статистику по дням.'
                  : 'Для выбранного токена пока не зафиксировано запросов.'
              }
            />
          ) : (
            <div className="h-68 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={dailyChartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                    axisLine={{ stroke: 'var(--border)' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--surface)',
                      border: '1px solid var(--border)',
                      borderRadius: '8px',
                      color: 'var(--foreground)',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="requests"
                    name="Запросы"
                    stroke="var(--primary)"
                    fill="var(--primary)"
                    fillOpacity={0.18}
                    strokeWidth={2}
                  />
                  <Area
                    type="monotone"
                    dataKey="audio_minutes"
                    name="Минуты аудио"
                    stroke="var(--info)"
                    fill="var(--info)"
                    fillOpacity={0.14}
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card className="lg:col-span-4">
          <CardHeader
            title="Распределение статусов"
            description="Общий срез по всем задачам кластера"
          />
          {statsQuery.isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : !stats || stats.total === 0 ? (
            <EmptyState
              compact
              icon={<Layers className="w-5 h-5" />}
              title="Нет данных"
              description="После выполнения задач здесь появится распределение по статусам."
            />
          ) : (
            <div className="h-68 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={statusBreakdown} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                    axisLine={{ stroke: 'var(--border)' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--surface)',
                      border: '1px solid var(--border)',
                      borderRadius: '8px',
                      color: 'var(--foreground)',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="value" name="Задач" fill="var(--primary)" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}
