import { apiService } from '@/services/api'
import type { MonitoringSummaryResponse, QueueStateResponse, TaskResponse, TaskStatus } from '@/types/api'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

const POLL_INTERVAL_MS = 5000
const MAX_BACKOFF_MS = 60000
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

function formatDateTimeShort(dateStr: string): string {
  const d = new Date(dateStr)
  return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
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
    completed: 'Завершено',
    failed: 'Ошибка',
  }
  if (!stage) return '-'
  return labels[stage] || stage
}

interface Filters {
  search: string
  statuses: TaskStatus[]
  workerId: string
  minDuration: string
  maxDuration: string
  dateFrom: string
  dateTo: string
  tokenName: string
}

const defaultFilters: Filters = {
  search: '',
  statuses: [],
  workerId: '',
  minDuration: '',
  maxDuration: '',
  dateFrom: '',
  dateTo: '',
  tokenName: '',
}

export const MonitoringPage = () => {
  const [tasks, setTasks] = useState<TaskResponse[]>([])
  const [queueState, setQueueState] = useState<QueueStateResponse['nodes']>([])
  const [stats, setStats] = useState<MonitoringSummaryResponse['stats']>({ total: 0, pending: 0, processing: 0, completed: 0, failed: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [filters, setFilters] = useState<Filters>(defaultFilters)
  const [showFilters, setShowFilters] = useState(false)
  const [sortBy, setSortBy] = useState<'createdAt' | 'startedAt' | 'duration' | 'fileSize'>('createdAt')
  const [sortDesc, setSortDesc] = useState(true)
  const consecutiveErrors = useRef(0)

  const fetchData = useCallback(async () => {
    let hadError = false

    try {
      const summary = await apiService.getMonitoringSummary()
      setTasks(summary.activeTasks)
      setStats(summary.stats)
      setError('')
    } catch (e: any) {
      const msg = e.response?.data?.message || e.message || 'Ошибка загрузки задач'
      setError(msg)
      hadError = true
      consecutiveErrors.current++
      console.warn('Monitoring summary error:', msg)
    }

    try {
      const queue = await apiService.getQueueState()
      setQueueState(queue.nodes)
    } catch (e: any) {
      console.warn('Queue state error:', e.message)
      if (!hadError) {
        hadError = true
        consecutiveErrors.current++
      }
    }

    if (!hadError) {
      consecutiveErrors.current = 0
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    let cancelled = false
    let timeoutId: ReturnType<typeof setTimeout>

    const scheduleNext = () => {
      if (cancelled) return
      const delay = consecutiveErrors.current > 0
        ? Math.min(POLL_INTERVAL_MS * Math.pow(2, consecutiveErrors.current - 1), MAX_BACKOFF_MS)
        : POLL_INTERVAL_MS
      timeoutId = setTimeout(async () => {
        if (cancelled) return
        await fetchData()
        scheduleNext()
      }, delay)
    }

    fetchData()
    scheduleNext()
    return () => {
      cancelled = true
      clearTimeout(timeoutId)
    }
  }, [fetchData])

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [])

  const workers = useMemo(() => {
    const ids = new Set<string>()
    tasks.forEach((t) => { if (t.assignedNodeId) ids.add(t.assignedNodeId) })
    return Array.from(ids).sort()
  }, [tasks])

  const tokens = useMemo(() => {
    const names = new Set<string>()
    tasks.forEach((t) => { if (t.tokenName) names.add(t.tokenName) })
    return Array.from(names).sort()
  }, [tasks])

  const filteredTasks = useMemo(() => {
    let result = [...tasks]

    if (filters.search) {
      const q = filters.search.toLowerCase()
      result = result.filter((t) =>
        t.taskId.toLowerCase().includes(q) ||
        getAudioName(t).toLowerCase().includes(q) ||
        (t.tokenName && t.tokenName.toLowerCase().includes(q))
      )
    }

    if (filters.statuses.length > 0) {
      result = result.filter((t) => filters.statuses.includes(t.status))
    }

    if (filters.workerId) {
      result = result.filter((t) => t.assignedNodeId === filters.workerId)
    }

    if (filters.minDuration) {
      const min = parseFloat(filters.minDuration) * 60
      result = result.filter((t) => t.durationSeconds != null && t.durationSeconds >= min)
    }

    if (filters.maxDuration) {
      const max = parseFloat(filters.maxDuration) * 60
      result = result.filter((t) => t.durationSeconds != null && t.durationSeconds <= max)
    }

    if (filters.dateFrom) {
      const from = new Date(filters.dateFrom).getTime()
      result = result.filter((t) => new Date(t.createdAt).getTime() >= from)
    }

    if (filters.dateTo) {
      const to = new Date(filters.dateTo).getTime() + 86400000
      result = result.filter((t) => new Date(t.createdAt).getTime() <= to)
    }

    if (filters.tokenName) {
      result = result.filter((t) => t.tokenName === filters.tokenName)
    }

    result.sort((a, b) => {
      let valA: number, valB: number
      switch (sortBy) {
        case 'createdAt':
          valA = new Date(a.createdAt).getTime()
          valB = new Date(b.createdAt).getTime()
          break
        case 'startedAt':
          valA = a.startedAt ? new Date(a.startedAt).getTime() : 0
          valB = b.startedAt ? new Date(b.startedAt).getTime() : 0
          break
        case 'duration':
          valA = a.startedAt ? now - new Date(a.startedAt).getTime() : 0
          valB = b.startedAt ? now - new Date(b.startedAt).getTime() : 0
          break
        case 'fileSize':
          valA = a.fileSize ?? 0
          valB = b.fileSize ?? 0
          break
        default:
          valA = new Date(a.createdAt).getTime()
          valB = new Date(b.createdAt).getTime()
      }
      return sortDesc ? valB - valA : valA - valB
    })

    return result
  }, [tasks, filters, sortBy, sortDesc, now])

  const toggleStatus = (status: TaskStatus) => {
    setFilters((prev) => ({
      ...prev,
      statuses: prev.statuses.includes(status)
        ? prev.statuses.filter((s) => s !== status)
        : [...prev.statuses, status],
    }))
  }

  const toggleSort = (col: typeof sortBy) => {
    if (sortBy === col) setSortDesc(!sortDesc)
    else { setSortBy(col); setSortDesc(true) }
  }

  const SortIcon = ({ col }: { col: typeof sortBy }) => (
    <span className={`ml-1 ${sortBy === col ? 'text-indigo-400' : 'text-gray-600'}`}>
      {sortBy === col ? (sortDesc ? '▼' : '▲') : '▽'}
    </span>
  )

  const clearFilters = () => setFilters(defaultFilters)

  const hasActiveFilters = filters.search || filters.statuses.length > 0 || filters.workerId ||
    filters.minDuration || filters.maxDuration || filters.dateFrom || filters.dateTo || filters.tokenName

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Мониторинг</h1>
          <p className="mt-1 text-sm text-gray-500">
            {filteredTasks.length} активных из {stats.total} задач{error ? ' • Данные могут быть устаревшими' : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 transition-colors">
            Новая
          </Link>
          <button
            onClick={() => setShowFilters(!showFilters)}
            className={`rounded-lg border px-4 py-2 text-sm font-medium transition-colors ${
              showFilters ? 'border-indigo-500 bg-indigo-500/20 text-indigo-400' : 'border-gray-600 bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            🔍 Фильтры {hasActiveFilters && <span className="ml-1 text-indigo-400">•</span>}
          </button>
          <button type="button" onClick={fetchData} disabled={loading} aria-label="Обновить" title="Обновить" className="rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-gray-300 hover:bg-gray-700 disabled:opacity-50 transition-colors">
            ↻
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/20 px-4 py-3">
          <p className="text-sm text-red-400">{error}</p>
          {tasks.length > 0 && (
            <p className="text-xs text-red-400/70 mt-1">Отображаются данные последнего успешного запроса</p>
          )}
        </div>
      )}

      {/* Filter panel */}
      {showFilters && (
        <div className="rounded-xl border border-gray-700 bg-gray-900 p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-gray-300">Фильтры</h3>
            {hasActiveFilters && (
              <button onClick={clearFilters} className="text-xs text-gray-500 hover:text-gray-300">
                Сбросить все
              </button>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {/* Search */}
            <div>
              <label className="block text-xs text-gray-400 mb-1">Поиск</label>
              <input
                type="text"
                value={filters.search}
                onChange={(e) => setFilters((p) => ({ ...p, search: e.target.value }))}
                placeholder="ID задачи, файл, токен..."
                className="w-full rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-sm text-gray-300 placeholder-gray-600 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
              />
            </div>

            {/* Worker */}
            <div>
              <label className="block text-xs text-gray-400 mb-1">Воркер</label>
              <select
                value={filters.workerId}
                onChange={(e) => setFilters((p) => ({ ...p, workerId: e.target.value }))}
                className="w-full rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-sm text-gray-300 focus:border-indigo-500 outline-none"
              >
                <option value="">Все воркеры</option>
                {workers.map((w) => (
                  <option key={w} value={w}>{w.slice(0, 16)}...</option>
                ))}
              </select>
            </div>

            {/* Token */}
            <div>
              <label className="block text-xs text-gray-400 mb-1">Токен</label>
              <select
                value={filters.tokenName}
                onChange={(e) => setFilters((p) => ({ ...p, tokenName: e.target.value }))}
                className="w-full rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-sm text-gray-300 focus:border-indigo-500 outline-none"
              >
                <option value="">Все токены</option>
                {tokens.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>

            {/* Duration range */}
            <div className="flex gap-2">
              <div className="flex-1">
                <label className="block text-xs text-gray-400 mb-1">Мин. длит. (мин)</label>
                <input
                  type="number"
                  min="0"
                  value={filters.minDuration}
                  onChange={(e) => setFilters((p) => ({ ...p, minDuration: e.target.value }))}
                  placeholder="0"
                  className="w-full rounded-lg border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-300 placeholder-gray-600 focus:border-indigo-500 outline-none"
                />
              </div>
              <div className="flex-1">
                <label className="block text-xs text-gray-400 mb-1">Макс. (мин)</label>
                <input
                  type="number"
                  min="0"
                  value={filters.maxDuration}
                  onChange={(e) => setFilters((p) => ({ ...p, maxDuration: e.target.value }))}
                  placeholder="∞"
                  className="w-full rounded-lg border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-300 placeholder-gray-600 focus:border-indigo-500 outline-none"
                />
              </div>
            </div>

            {/* Date range */}
            <div className="flex gap-2">
              <div className="flex-1">
                <label className="block text-xs text-gray-400 mb-1">От</label>
                <input
                  type="date"
                  value={filters.dateFrom}
                  onChange={(e) => setFilters((p) => ({ ...p, dateFrom: e.target.value }))}
                  className="w-full rounded-lg border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-300 focus:border-indigo-500 outline-none"
                />
              </div>
              <div className="flex-1">
                <label className="block text-xs text-gray-400 mb-1">До</label>
                <input
                  type="date"
                  value={filters.dateTo}
                  onChange={(e) => setFilters((p) => ({ ...p, dateTo: e.target.value }))}
                  className="w-full rounded-lg border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-300 focus:border-indigo-500 outline-none"
                />
              </div>
            </div>
          </div>

          {/* Status filters */}
          <div>
            <label className="block text-xs text-gray-400 mb-2">Статусы</label>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(STATUS_COLORS) as TaskStatus[]).map((status) => {
                const s = STATUS_COLORS[status]
                const isActive = filters.statuses.includes(status)
                const countMap: Record<string, number> = stats
                const count = countMap[status.toLowerCase()] ?? 0
                return (
                  <button
                    key={status}
                    onClick={() => toggleStatus(status)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-medium transition-all ${
                      isActive ? `${s.bg} ${s.text} ${s.border}` : 'border-gray-700 bg-gray-800 text-gray-400 hover:border-gray-600'
                    }`}
                  >
                    <span>{s.label}</span>
                    <span className={`${isActive ? '' : 'text-gray-600'}`}>({count})</span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {/* Stats cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-3">
          <p className="text-xs text-gray-500">Всего</p>
          <p className="text-xl font-bold text-white mt-0.5">{stats.total}</p>
        </div>
        <div className="rounded-xl border border-amber-500/20 bg-gray-900 p-3">
          <p className="text-xs text-gray-500">В очереди</p>
          <p className="text-xl font-bold text-amber-400 mt-0.5">{stats.pending}</p>
        </div>
        <div className="rounded-xl border border-indigo-500/20 bg-gray-900 p-3">
          <p className="text-xs text-gray-500">В обработке</p>
          <p className="text-xl font-bold text-indigo-400 mt-0.5">{stats.processing}</p>
        </div>
        <div className="rounded-xl border border-emerald-500/20 bg-gray-900 p-3">
          <p className="text-xs text-gray-500">Завершено</p>
          <p className="text-xl font-bold text-emerald-400 mt-0.5">{stats.completed}</p>
        </div>
        <div className="rounded-xl border border-red-500/20 bg-gray-900 p-3">
          <p className="text-xs text-gray-500">Ошибки</p>
          <p className="text-xl font-bold text-red-400 mt-0.5">{stats.failed}</p>
        </div>
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-3">
          <p className="text-xs text-gray-500">Воркеров</p>
          <p className="text-xl font-bold text-emerald-400 mt-0.5">{queueState.length}</p>
        </div>
      </div>

      {/* Workers status */}
      {queueState.length > 0 && (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
          <h3 className="text-sm font-semibold text-gray-400 mb-3">Воркеры</h3>
          <div className="flex flex-wrap gap-3">
            {queueState.map((node) => {
              const load = node.maxQueue > 0 ? Math.round((node.activeJobs / node.maxQueue) * 100) : 0
              return (
                <div key={node.nodeId} className="rounded-lg border border-gray-700 bg-gray-800/50 p-3 min-w-[160px]">
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-mono text-xs text-indigo-400">{node.nodeId.slice(0, 10)}...</span>
                    <span className="text-xs text-gray-500">{node.activeJobs}/{node.maxQueue}</span>
                  </div>
                  <div className="h-1 w-full rounded-full bg-gray-700">
                    <div className={`h-1 rounded-full transition-all ${load > 80 ? 'bg-amber-500' : 'bg-indigo-500'}`} style={{ width: `${load}%` }} />
                  </div>
                  {node.runningTaskIds.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {node.runningTaskIds.map((id) => (
                        <span key={id} className="text-xs font-mono bg-indigo-500/20 text-indigo-400 px-1 py-0.5 rounded">{id.slice(0, 6)}...</span>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Table */}
      {loading && tasks.length === 0 ? (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-12 text-center">
          <div className="h-10 w-10 rounded-full border-2 border-gray-700 border-t-indigo-500 animate-spin mx-auto mb-4" />
          <p className="text-gray-500">Загрузка...</p>
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/50 p-12 text-center">
          <p className="text-gray-400">Нет задач</p>
          {hasActiveFilters && <button onClick={clearFilters} className="mt-2 text-sm text-indigo-400 hover:underline">Сбросить фильтры</button>}
        </div>
      ) : (
        <div className="rounded-xl border border-gray-800 bg-gray-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-800 bg-gray-900/80">
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider cursor-pointer hover:text-gray-300" onClick={() => toggleSort('createdAt')}>
                    ID <SortIcon col="createdAt" />
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider">Статус</th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider">Воркер</th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider">Аудио</th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider cursor-pointer hover:text-gray-300" onClick={() => toggleSort('fileSize')}>
                    Размер <SortIcon col="fileSize" />
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider">Длит.</th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider cursor-pointer hover:text-gray-300" onClick={() => toggleSort('startedAt')}>
                    Начато <SortIcon col="startedAt" />
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider cursor-pointer hover:text-gray-300" onClick={() => toggleSort('duration')}>
                    В работе <SortIcon col="duration" />
                  </th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider">Этап</th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider">Прогресс</th>
                  <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-400 uppercase tracking-wider">Токен</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {filteredTasks.map((task) => {
                  const s = STATUS_COLORS[task.status]
                  const elapsed = task.startedAt && task.status === 'PROCESSING' ? now - new Date(task.startedAt).getTime() : 0
                  const isProcessing = task.status === 'PROCESSING'

                  return (
                    <tr key={task.taskId} className={`hover:bg-gray-800/30 transition-colors ${isProcessing ? 'bg-indigo-500/5' : ''}`}>
                      <td className="px-3 py-2.5">
                        <p className="font-mono text-gray-200 text-xs">{task.taskId.slice(0, 8)}…{task.taskId.slice(-4)}</p>
                        <p className="text-[10px] text-gray-500">{formatDateTimeShort(task.createdAt)}</p>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${s.bg} ${s.text} ${s.border}`}>{s.label}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        {task.assignedNodeId ? (
                          <span className="font-mono text-indigo-400 text-xs">{task.assignedNodeId.slice(0, 10)}...</span>
                        ) : (
                          <span className="text-gray-600 text-xs">-</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="text-gray-400 text-xs max-w-[100px] truncate block" title={task.audioUrl || task.filePath || '-'}>
                          {getAudioName(task)}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-gray-400 text-xs">{formatFileSize(task.fileSize)}</td>
                      <td className="px-3 py-2.5 text-gray-400 text-xs">
                        {task.durationSeconds != null ? (task.durationSeconds < 60 ? `${task.durationSeconds.toFixed(0)}с` : `${(task.durationSeconds / 60).toFixed(1)}м`) : '-'}
                      </td>
                      <td className="px-3 py-2.5 text-gray-400 text-xs">{task.startedAt ? formatDateTimeShort(task.startedAt) : '-'}</td>
                      <td className="px-3 py-2.5">
                        {isProcessing && task.startedAt ? (
                          <span className="text-indigo-400 font-medium text-xs tabular-nums">{formatDuration(elapsed)}</span>
                        ) : task.status === 'COMPLETED' && task.processingTime != null ? (
                          <span className="text-emerald-400 text-xs">{formatDuration(task.processingTime * 1000)}</span>
                        ) : (
                          <span className="text-gray-600 text-xs">-</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-gray-400 text-xs">{getStageLabel(task.lastStage)}</td>
                      <td className="px-3 py-2.5">
                        {task.progressPct != null ? (
                          <div className="flex items-center gap-1.5">
                            <div className="w-10 h-1 rounded-full bg-gray-700">
                              <div className={`h-1 rounded-full ${task.status === 'FAILED' ? 'bg-red-500' : 'bg-indigo-500'}`} style={{ width: `${Math.min(100, task.progressPct)}%` }} />
                            </div>
                            <span className="text-gray-400 text-xs tabular-nums">{Math.round(task.progressPct)}%</span>
                          </div>
                        ) : (
                          <span className="text-gray-600 text-xs">-</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {task.tokenName ? (
                          <span className="text-xs text-gray-400">{task.tokenName}</span>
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
