import { apiService } from '@/services/api'
import type { QueueStateResponse, TaskResponse, TaskStatus } from '@/types/api'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

const POLL_INTERVAL_MS = 3000
const STATUS_COLORS: Record<TaskStatus, { bg: string; text: string; border: string; label: string }> = {
  PENDING: { bg: 'bg-amber-500/20', text: 'text-amber-400', border: 'border-amber-500/30', label: 'В очереди' },
  PROCESSING: { bg: 'bg-indigo-500/20', text: 'text-indigo-400', border: 'border-indigo-500/30', label: 'Обрабатывается' },
  COMPLETED: { bg: 'bg-emerald-500/20', text: 'text-emerald-400', border: 'border-emerald-500/30', label: 'Завершено' },
  FAILED: { bg: 'bg-red-500/20', text: 'text-red-400', border: 'border-red-500/30', label: 'Ошибка' },
}

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days > 0) return `${days}д ${hours % 24}ч`
  if (hours > 0) return `${hours}ч ${minutes % 60}м`
  if (minutes > 0) return `${minutes}м ${seconds % 60}с`
  return `${seconds}с`
}

function formatDateTime(dateStr: string): string {
  const d = new Date(dateStr)
  return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null) return '-'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function getAudioName(task: TaskResponse): string {
  if (task.audioUrl) {
    try {
      const url = new URL(task.audioUrl)
      const parts = url.pathname.split('/')
      return parts[parts.length - 1] || task.audioUrl.slice(0, 30)
    } catch {
      return task.audioUrl.slice(0, 30)
    }
  }
  if (task.filePath) {
    const parts = task.filePath.split('/')
    return parts[parts.length - 1]
  }
  return '-'
}

function getStageLabel(stage: string | null | undefined): string {
  const labels: Record<string, string> = {
    loading_audio: 'Загрузка',
    diarization: 'Диаризация',
    transcribing: 'Транскрибация',
    saving_result: 'Сохранение',
    model_loading: 'Загрузка модели',
  }
  if (!stage) return '-'
  return labels[stage] || stage
}

export const MonitoringPage = () => {
  const [tasks, setTasks] = useState<TaskResponse[]>([])
  const [queueState, setQueueState] = useState<QueueStateResponse['nodes']>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now())
  const [statusFilter, setStatusFilter] = useState<string>('')
  const [workerFilter, setWorkerFilter] = useState<string>('')
  const [sortBy, setSortBy] = useState<'createdAt' | 'startedAt' | 'duration'>('createdAt')
  const [sortDesc, setSortDesc] = useState(true)

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [])

  const fetchData = useCallback(async () => {
    try {
      const [allTasks, queue] = await Promise.all([
        apiService.getAllTasks(1, 500, statusFilter || undefined),
        apiService.getQueueState(),
      ])
      setTasks(allTasks.data)
      setQueueState(queue.nodes)
      setError('')
    } catch (e: any) {
      setError(e.response?.data?.message || 'Ошибка загрузки данных')
    } finally {
      setLoading(false)
    }
  }, [statusFilter])

  useEffect(() => {
    fetchData()
    const interval = setInterval(fetchData, POLL_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [fetchData])

  const stats = useMemo(() => {
    const pending = tasks.filter((t) => t.status === 'PENDING')
    const processing = tasks.filter((t) => t.status === 'PROCESSING')
    const completed = tasks.filter((t) => t.status === 'COMPLETED')
    const failed = tasks.filter((t) => t.status === 'FAILED')
    return { total: tasks.length, pending: pending.length, processing: processing.length, completed: completed.length, failed: failed.length }
  }, [tasks])

  const filteredTasks = useMemo(() => {
    let result = [...tasks]
    if (workerFilter) {
      result = result.filter((t) => t.assignedNodeId === workerFilter)
    }
    result.sort((a, b) => {
      let valA: number, valB: number
      if (sortBy === 'createdAt') {
        valA = new Date(a.createdAt).getTime()
        valB = new Date(b.createdAt).getTime()
      } else if (sortBy === 'startedAt') {
        valA = a.startedAt ? new Date(a.startedAt).getTime() : 0
        valB = b.startedAt ? new Date(b.startedAt).getTime() : 0
      } else {
        valA = a.startedAt ? now - new Date(a.startedAt).getTime() : 0
        valB = b.startedAt ? now - new Date(b.startedAt).getTime() : 0
      }
      return sortDesc ? valB - valA : valA - valB
    })
    return result
  }, [tasks, workerFilter, sortBy, sortDesc, now])

  const workers = useMemo(() => {
    const ids = new Set<string>()
    tasks.forEach((t) => { if (t.assignedNodeId) ids.add(t.assignedNodeId) })
    return Array.from(ids).sort()
  }, [tasks])

  const uniqueWorkers = useMemo(() => {
    return queueState.map((n) => n.nodeId).sort()
  }, [queueState])

  const toggleSort = (col: typeof sortBy) => {
    if (sortBy === col) setSortDesc(!sortDesc)
    else { setSortBy(col); setSortDesc(true) }
  }

  const SortIcon = ({ col }: { col: typeof sortBy }) => (
    <span className={`ml-1 ${sortBy === col ? 'text-indigo-400' : 'text-gray-600'}`}>
      {sortBy === col ? (sortDesc ? '▼' : '▲') : '▽'}
    </span>
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Мониторинг задач</h1>
          <p className="mt-1 text-sm text-gray-500">
            Все задачи в системе • Обновляется каждые 3 секунды
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link to="/" className="rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-500 transition-colors">
            Новая транскрибация
          </Link>
          <button type="button" onClick={fetchData} disabled={loading} className="rounded-lg border border-gray-600 bg-gray-800 px-4 py-2.5 text-sm font-medium text-gray-300 hover:bg-gray-700 disabled:opacity-50 transition-colors">
            {loading ? '...' : '↻'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/20 px-4 py-3">
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {/* Stats cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <button
          onClick={() => setStatusFilter('')}
          className={`rounded-xl border p-4 text-left transition-all ${!statusFilter ? 'border-indigo-500/50 bg-indigo-500/10' : 'border-gray-800 bg-gray-900 hover:border-gray-700'}`}
        >
          <p className="text-sm text-gray-500">Всего</p>
          <p className="text-2xl font-bold text-white mt-1">{stats.total}</p>
        </button>
        <button
          onClick={() => setStatusFilter('PENDING')}
          className={`rounded-xl border p-4 text-left transition-all ${statusFilter === 'PENDING' ? 'border-amber-500/50 bg-amber-500/10' : 'border-gray-800 bg-gray-900 hover:border-gray-700'}`}
        >
          <p className="text-sm text-gray-500">В очереди</p>
          <p className="text-2xl font-bold text-amber-400 mt-1">{stats.pending}</p>
        </button>
        <button
          onClick={() => setStatusFilter('PROCESSING')}
          className={`rounded-xl border p-4 text-left transition-all ${statusFilter === 'PROCESSING' ? 'border-indigo-500/50 bg-indigo-500/10' : 'border-gray-800 bg-gray-900 hover:border-gray-700'}`}
        >
          <p className="text-sm text-gray-500">В обработке</p>
          <p className="text-2xl font-bold text-indigo-400 mt-1">{stats.processing}</p>
        </button>
        <button
          onClick={() => setStatusFilter('COMPLETED')}
          className={`rounded-xl border p-4 text-left transition-all ${statusFilter === 'COMPLETED' ? 'border-emerald-500/50 bg-emerald-500/10' : 'border-gray-800 bg-gray-900 hover:border-gray-700'}`}
        >
          <p className="text-sm text-gray-500">Завершено</p>
          <p className="text-2xl font-bold text-emerald-400 mt-1">{stats.completed}</p>
        </button>
        <button
          onClick={() => setStatusFilter('FAILED')}
          className={`rounded-xl border p-4 text-left transition-all ${statusFilter === 'FAILED' ? 'border-red-500/50 bg-red-500/10' : 'border-gray-800 bg-gray-900 hover:border-gray-700'}`}
        >
          <p className="text-sm text-gray-500">Ошибки</p>
          <p className="text-2xl font-bold text-red-400 mt-1">{stats.failed}</p>
        </button>
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
          <p className="text-sm text-gray-500">Воркеры</p>
          <p className="text-2xl font-bold text-emerald-400 mt-1">{uniqueWorkers.length}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 items-center">
        <div className="flex items-center gap-2">
          <label className="text-sm text-gray-400">Воркер:</label>
          <select
            value={workerFilter}
            onChange={(e) => setWorkerFilter(e.target.value)}
            className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-sm text-gray-300 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
          >
            <option value="">Все воркеры</option>
            {workers.map((w) => (
              <option key={w} value={w}>{w.slice(0, 12)}...</option>
            ))}
          </select>
        </div>
        <div className="text-sm text-gray-600">
          Показано: {filteredTasks.length} из {tasks.length}
        </div>
      </div>

      {/* Workers status bar */}
      {uniqueWorkers.length > 0 && (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
          <h3 className="text-sm font-semibold text-gray-400 mb-3">Активные воркеры</h3>
          <div className="flex flex-wrap gap-3">
            {queueState.map((node) => {
              const load = node.maxQueue > 0 ? Math.round((node.activeJobs / node.maxQueue) * 100) : 0
              return (
                <div key={node.nodeId} className="rounded-lg border border-gray-700 bg-gray-800/50 p-3 min-w-[180px]">
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-mono text-sm text-indigo-400">{node.nodeId.slice(0, 12)}...</span>
                    <span className="text-xs text-gray-500">{node.activeJobs}/{node.maxQueue}</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-gray-700">
                    <div
                      className={`h-1.5 rounded-full transition-all ${load > 80 ? 'bg-amber-500' : 'bg-indigo-500'}`}
                      style={{ width: `${load}%` }}
                    />
                  </div>
                  {node.runningTaskIds.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {node.runningTaskIds.map((id) => (
                        <span key={id} className="text-xs font-mono bg-indigo-500/20 text-indigo-400 px-1.5 py-0.5 rounded">
                          {id.slice(0, 6)}...
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Tasks table */}
      {loading && tasks.length === 0 ? (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-12 text-center">
          <div className="h-10 w-10 rounded-full border-2 border-gray-700 border-t-indigo-500 animate-spin mx-auto mb-4" />
          <p className="text-gray-500">Загрузка данных...</p>
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/50 p-12 text-center">
          <p className="text-gray-400">Нет задач для отображения</p>
        </div>
      ) : (
        <div className="rounded-xl border border-gray-800 bg-gray-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-800 bg-gray-900/80">
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider cursor-pointer hover:text-gray-300" onClick={() => toggleSort('createdAt')}>
                    ID задачи <SortIcon col="createdAt" />
                  </th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Статус</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Воркер</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Аудио</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Размер</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Длит.</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider cursor-pointer hover:text-gray-300" onClick={() => toggleSort('startedAt')}>
                    Начато <SortIcon col="startedAt" />
                  </th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider cursor-pointer hover:text-gray-300" onClick={() => toggleSort('duration')}>
                    В работе <SortIcon col="duration" />
                  </th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Этап</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Прогресс</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Токен</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {filteredTasks.map((task) => {
                  const s = STATUS_COLORS[task.status]
                  const elapsed = task.startedAt ? now - new Date(task.startedAt).getTime() : 0
                  const isProcessing = task.status === 'PROCESSING'

                  return (
                    <tr
                      key={task.taskId}
                      className={`hover:bg-gray-800/30 transition-colors ${isProcessing ? 'bg-indigo-500/5' : ''}`}
                    >
                      <td className="px-3 py-3">
                        <div>
                          <p className="font-mono text-gray-200 text-xs" title={task.taskId}>
                            {task.taskId.slice(0, 8)}…{task.taskId.slice(-4)}
                          </p>
                          <p className="text-[10px] text-gray-500 mt-0.5">{formatDateTime(task.createdAt)}</p>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${s.bg} ${s.text} ${s.border}`}>
                          {s.label}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        {task.assignedNodeId ? (
                          <span className="font-mono text-indigo-400 text-xs" title={task.assignedNodeId}>
                            {task.assignedNodeId.slice(0, 10)}...
                          </span>
                        ) : (
                          <span className="text-gray-600 text-xs">-</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <span className="text-gray-400 text-xs max-w-[120px] truncate block" title={task.audioUrl || task.filePath || '-'}>
                          {getAudioName(task)}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-gray-400 text-xs">
                        {formatFileSize(task.fileSize)}
                      </td>
                      <td className="px-3 py-3 text-gray-400 text-xs">
                        {task.durationSeconds != null ? (
                          task.durationSeconds < 60 ? `${task.durationSeconds.toFixed(0)}с` : `${(task.durationSeconds / 60).toFixed(1)}м`
                        ) : '-'}
                      </td>
                      <td className="px-3 py-3 text-gray-400 text-xs">
                        {task.startedAt ? formatDateTime(task.startedAt) : '-'}
                      </td>
                      <td className="px-3 py-3">
                        {isProcessing && task.startedAt ? (
                          <span className="text-indigo-400 font-medium text-xs tabular-nums">
                            {formatDuration(elapsed)}
                          </span>
                        ) : task.status === 'COMPLETED' && task.processingTime != null ? (
                          <span className="text-emerald-400 text-xs">{formatDuration(task.processingTime * 1000)}</span>
                        ) : (
                          <span className="text-gray-600 text-xs">-</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-gray-400 text-xs">
                        {getStageLabel(task.lastStage)}
                      </td>
                      <td className="px-3 py-3">
                        {task.progressPct != null ? (
                          <div className="flex items-center gap-1.5">
                            <div className="w-12 h-1.5 rounded-full bg-gray-700">
                              <div
                                className={`h-1.5 rounded-full ${task.status === 'FAILED' ? 'bg-red-500' : 'bg-indigo-500'}`}
                                style={{ width: `${Math.min(100, task.progressPct)}%` }}
                              />
                            </div>
                            <span className="text-gray-400 text-xs tabular-nums">{Math.round(task.progressPct)}%</span>
                          </div>
                        ) : (
                          <span className="text-gray-600 text-xs">-</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        {task.tokenName ? (
                          <span className="text-xs text-gray-400" title={task.tokenValue || ''}>{task.tokenName}</span>
                        ) : task.tokenValue ? (
                          <span className="font-mono text-xs text-gray-500">{task.tokenValue}</span>
                        ) : (
                          <span className="text-gray-600 text-xs">-</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}