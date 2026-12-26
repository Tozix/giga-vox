import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  Eye,
  ListChecks,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Skeleton,
  Tabs,
  useToast,
} from '@/components/ui'
import { apiService, extractApiError } from '@/services/api'
import type { TaskResponse, TaskStatus } from '@/types/api'
import {
  formatDateTime,
  formatDuration,
  formatNumber,
  getStageLabel,
  getStatusLabel,
} from '@/utils/format'
import { TaskDetailDrawer } from './TaskDetailDrawer'

type StatusFilter = 'ALL' | TaskStatus

function statusVariant(status: TaskStatus) {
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

export function TasksView() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const statusParam = (searchParams.get('status') ?? 'ALL') as StatusFilter
  const statusFilter: StatusFilter = ['ALL', 'PROCESSING', 'PENDING', 'COMPLETED', 'FAILED'].includes(
    statusParam,
  )
    ? statusParam
    : 'ALL'
  const queryParam = searchParams.get('q') ?? ''
  const selectedTaskId = searchParams.get('task')

  const [selectedCache, setSelectedCache] = useState<TaskResponse | null>(null)

  const tasksQuery = useQuery({
    queryKey: ['tasks', 'list', statusFilter],
    queryFn: () =>
      apiService.getAllTasks(1, 100, statusFilter === 'ALL' ? undefined : statusFilter),
    refetchInterval: 5000,
  })

  const statsQuery = useQuery({
    queryKey: ['tasks', 'stats'],
    queryFn: () => apiService.getStats(),
    refetchInterval: 10000,
  })

  const retryMutation = useMutation({
    mutationFn: (taskId: string) => apiService.retryTask(taskId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tasks'] })
      toast.success('Задача поставлена на повторную обработку')
    },
    onError: (err) => {
      toast.error('Не удалось повторить задачу', extractApiError(err))
    },
  })

  const setFilter = (next: StatusFilter) => {
    const params = new URLSearchParams(searchParams)
    if (next === 'ALL') params.delete('status')
    else params.set('status', next)
    setSearchParams(params, { replace: true })
  }

  const setSearch = (q: string) => {
    const params = new URLSearchParams(searchParams)
    if (!q.trim()) params.delete('q')
    else params.set('q', q)
    setSearchParams(params, { replace: true })
  }

  const openTask = (task: TaskResponse) => {
    setSelectedCache(task)
    const params = new URLSearchParams(searchParams)
    params.set('task', task.taskId)
    setSearchParams(params)
  }

  const closeTask = () => {
    const params = new URLSearchParams(searchParams)
    params.delete('task')
    setSearchParams(params, { replace: true })
  }

  const filteredTasks = useMemo(() => {
    const list = tasksQuery.data?.data ?? []
    const q = queryParam.trim().toLowerCase()
    if (!q) return list
    return list.filter(
      (t) =>
        t.taskId.toLowerCase().includes(q) ||
        (t.transcriptText ?? '').toLowerCase().includes(q) ||
        (t.assignedNodeId ?? '').toLowerCase().includes(q) ||
        (t.tokenName ?? '').toLowerCase().includes(q) ||
        (t.errorMessage ?? '').toLowerCase().includes(q),
    )
  }, [tasksQuery.data?.data, queryParam])

  const stats = statsQuery.data

  const filterTabs = [
    { id: 'ALL' as const, label: 'Все', badge: stats?.total },
    { id: 'PROCESSING' as const, label: 'В работе', badge: stats?.processing },
    { id: 'PENDING' as const, label: 'В очереди', badge: stats?.pending },
    { id: 'COMPLETED' as const, label: 'Готово', badge: stats?.completed },
    { id: 'FAILED' as const, label: 'Ошибка', badge: stats?.failed },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
            Задачи и история
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Очередь обработки, журнал событий TaskEvent и повторный запуск
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={tasksQuery.isFetching && !tasksQuery.isLoading}
          onClick={() => void tasksQuery.refetch()}
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Обновить
        </Button>
      </div>

      {/* Filters toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <Tabs
          items={filterTabs}
          value={statusFilter}
          onChange={setFilter}
          ariaLabel="Фильтр задач по статусу"
        />

        <div className="relative w-full md:w-72">
          <Search
            className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={queryParam}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск по ID, тексту, воркеру…"
            aria-label="Поиск задач"
            className="w-full h-9 pl-9 pr-8 rounded-[var(--radius-sm)] border border-border bg-surface text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {queryParam && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Очистить поиск"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Error */}
      {tasksQuery.isError && (
        <div
          role="alert"
          className="rounded-[var(--radius-md)] border border-destructive/40 bg-destructive-soft p-4 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-sm text-destructive">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{extractApiError(tasksQuery.error, 'Не удалось загрузить список задач')}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void tasksQuery.refetch()}>
            Повторить
          </Button>
        </div>
      )}

      {/* Loading */}
      {tasksQuery.isLoading ? (
        <Card padding="md" className="space-y-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <Skeleton key={idx} className="h-12 w-full" />
          ))}
        </Card>
      ) : filteredTasks.length === 0 ? (
        <Card>
          <EmptyState
            icon={<ListChecks className="w-5 h-5" />}
            title={
              queryParam || statusFilter !== 'ALL'
                ? 'Задачи по выбранным фильтрам не найдены'
                : 'Задач пока нет'
            }
            description={
              queryParam || statusFilter !== 'ALL'
                ? 'Сбросьте фильтр статуса или поисковый запрос.'
                : 'Отправьте первую аудиозапись на странице транскрибации.'
            }
            action={
              (queryParam || statusFilter !== 'ALL') && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setFilter('ALL')
                    setSearch('')
                  }}
                >
                  Сбросить фильтры
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <>
          {/* Desktop Table */}
          <Card padding="none" className="hidden lg:block overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-left border-collapse text-sm">
                <colgroup>
                  <col className="w-[126px]" />
                  <col />
                  <col className="w-[152px]" />
                  <col className="w-[100px]" />
                  <col className="w-[136px]" />
                  <col className="w-[216px]" />
                </colgroup>
                <thead>
                  <tr className="bg-surface-subtle border-b border-border text-xs font-medium text-muted-foreground">
                    <th className="py-3 px-4">Статус</th>
                    <th className="py-3 px-4">Задача / Фрагмент</th>
                    <th className="py-3 px-4">Воркер / Этап</th>
                    <th className="py-3 px-4 text-right">Длительность</th>
                    <th className="py-3 px-4 text-right">Создана</th>
                    <th className="py-3 px-4 text-right">Действия</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredTasks.map((task) => (
                    <tr
                      key={task.taskId}
                      className="hover:bg-surface-raised/50 transition-colors"
                    >
                      <td className="py-3 px-4 align-middle whitespace-nowrap">
                        <Badge variant={statusVariant(task.status)} dot>
                          {getStatusLabel(task.status)}
                        </Badge>
                      </td>
                      <td className="py-3 px-4 align-middle min-w-0">
                        <div className="font-mono text-xs text-muted-foreground truncate">
                          {task.taskId.slice(0, 12)}
                          {task.tokenName ? ` · ${task.tokenName}` : ''}
                        </div>
                        <p
                          className="text-sm text-foreground truncate mt-0.5"
                          title={
                            task.transcriptText?.trim() ||
                            task.errorMessage ||
                            task.audioUrl ||
                            undefined
                          }
                        >
                          {task.transcriptText?.trim() ||
                            task.errorMessage ||
                            task.audioUrl ||
                            'Ожидает обработки…'}
                        </p>
                      </td>
                      <td className="py-3 px-4 align-middle min-w-0">
                        <div className="text-xs font-mono text-foreground truncate">
                          {task.assignedNodeId || '—'}
                        </div>
                        <div className="text-xs text-muted-foreground tabular-nums truncate">
                          {task.status === 'PROCESSING'
                            ? `${getStageLabel(task.lastStage)}${
                                task.progressPct != null ? ` (${Math.round(task.progressPct)}%)` : ''
                              }`
                            : task.processingTime != null
                              ? `${task.processingTime.toFixed(1)}\u00A0с`
                              : '—'}
                        </div>
                      </td>
                      <td className="py-3 px-4 align-middle text-right font-mono text-xs tabular-nums whitespace-nowrap">
                        {formatDuration(task.durationSeconds)}
                      </td>
                      <td className="py-3 px-4 align-middle text-right font-mono text-xs tabular-nums text-muted-foreground whitespace-nowrap">
                        {formatDateTime(task.createdAt)}
                      </td>
                      <td className="py-3 px-4 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {task.status === 'FAILED' && (
                            <Button
                              variant="outline"
                              size="sm"
                              loading={
                                retryMutation.isPending && retryMutation.variables === task.taskId
                              }
                              onClick={() => retryMutation.mutate(task.taskId)}
                              leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                            >
                              Повтор
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openTask(task)}
                            leftIcon={<Eye className="w-3.5 h-3.5" />}
                          >
                            Открыть
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-4 py-2.5 border-t border-border bg-surface-subtle text-xs text-muted-foreground tabular-nums">
              Показано {formatNumber(filteredTasks.length)} из {formatNumber(tasksQuery.data?.total ?? filteredTasks.length)}
            </div>
          </Card>

          {/* Mobile & Tablet Cards */}
          <div className="lg:hidden space-y-2.5">
            {filteredTasks.map((task) => (
              <Card key={task.taskId} padding="sm" className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant={statusVariant(task.status)} dot>
                    {getStatusLabel(task.status)}
                  </Badge>
                  <span className="text-xs font-mono tabular-nums text-muted-foreground">
                    {formatDateTime(task.createdAt)}
                  </span>
                </div>

                <div className="min-w-0">
                  <div className="text-xs font-mono text-muted-foreground">
                    {task.taskId.slice(0, 12)}
                    {task.assignedNodeId ? ` · ${task.assignedNodeId}` : ''}
                  </div>
                  <p className="text-sm text-foreground line-clamp-2 mt-0.5 break-words">
                    {task.transcriptText?.trim() ||
                      task.errorMessage ||
                      task.audioUrl ||
                      getStageLabel(task.lastStage)}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-border">
                  <span className="text-xs font-mono tabular-nums text-muted-foreground">
                    Аудио: {formatDuration(task.durationSeconds)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {task.status === 'FAILED' && (
                      <Button
                        variant="outline"
                        size="sm"
                        loading={
                          retryMutation.isPending && retryMutation.variables === task.taskId
                        }
                        onClick={() => retryMutation.mutate(task.taskId)}
                      >
                        Повтор
                      </Button>
                    )}
                    <Button variant="secondary" size="sm" onClick={() => openTask(task)}>
                      Детали
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      <TaskDetailDrawer
        taskId={selectedTaskId}
        initialTask={selectedCache?.taskId === selectedTaskId ? selectedCache : null}
        onClose={closeTask}
      />
    </div>
  )
}
