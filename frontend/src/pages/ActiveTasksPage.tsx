import { apiService } from '@/services/api'
import type { TaskResponse } from '@/types/api'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

const POLL_INTERVAL_MS = 2500
const ACTIVE_STATUSES = 'PENDING,PROCESSING'

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  if (hours > 0) {
    return `${hours}ч ${minutes % 60}м`
  }
  if (minutes > 0) {
    return `${minutes}м ${seconds % 60}с`
  }
  return `${seconds}с`
}

export const ActiveTasksPage = () => {
  const [tasks, setTasks] = useState<TaskResponse[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const pollingRefs = useRef<Record<string, number>>({})

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [])

  const fetchActiveTasks = useCallback(async () => {
    try {
      const { data } = await apiService.getHistory(1, 100, ACTIVE_STATUSES)
      return data ?? []
    } catch (e: any) {
      setError(e.response?.data?.message || 'Ошибка загрузки списка задач')
      return []
    }
  }, [])

  const startPolling = useCallback((taskId: string) => {
    if (pollingRefs.current[taskId]) return
    const interval = window.setInterval(async () => {
      try {
        const data = await apiService.getTask(taskId)
        setTasks((prev) => prev.map((t) => (t.taskId === taskId ? data : t)))
        if (data.status === 'COMPLETED' || data.status === 'FAILED') {
          clearInterval(pollingRefs.current[taskId])
          delete pollingRefs.current[taskId]
        }
      } catch {
        // silent
      }
    }, POLL_INTERVAL_MS)
    pollingRefs.current[taskId] = interval
  }, [])

  const loadAndPoll = useCallback(async () => {
    setError('')
    setLoading(true)
    const list = await fetchActiveTasks()
    setTasks(list)
    list.forEach((t) => startPolling(t.taskId))
    setLoading(false)
  }, [fetchActiveTasks, startPolling])

  useEffect(() => {
    loadAndPoll()
    return () => {
      Object.values(pollingRefs.current).forEach(window.clearInterval)
      pollingRefs.current = {}
    }
  }, [loadAndPoll])

  const hasActive = tasks.some((t) => t.status === 'PENDING' || t.status === 'PROCESSING')
  const completedCount = tasks.filter((t) => t.status === 'COMPLETED' || t.status === 'FAILED').length

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Задачи в работе</h1>
          <p className="mt-1 text-sm text-gray-500">
            Список задач в очереди и в обработке. Данные подгружаются с сервера — можно уходить со страницы и возвращаться.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            to="/"
            className="rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-500 transition-colors"
          >
            Новая транскрибация
          </Link>
          <button
            type="button"
            onClick={loadAndPoll}
            disabled={loading}
            className="rounded-lg border border-gray-600 bg-gray-800 px-4 py-2.5 text-sm font-medium text-gray-300 hover:bg-gray-700 disabled:opacity-50 transition-colors"
          >
            {loading ? 'Загрузка...' : 'Обновить'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/20 px-4 py-3">
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {loading && tasks.length === 0 ? (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-12 text-center">
          <div className="h-10 w-10 rounded-full border-2 border-gray-700 border-t-indigo-500 animate-spin mx-auto mb-4" />
          <p className="text-gray-500">Загрузка списка задач...</p>
        </div>
      ) : tasks.length === 0 ? (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-12 text-center">
          <p className="text-gray-400 mb-2">Нет задач в очереди или в обработке</p>
          <p className="text-sm text-gray-500 mb-6">
            Отправьте файлы на странице «Транскрибация» — они появятся здесь.
          </p>
          <Link
            to="/"
            className="inline-flex rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-500"
          >
            Перейти к транскрибации
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {hasActive && (
            <div className="flex items-center gap-2 text-sm text-gray-400">
              <div className="h-2 w-2 rounded-full bg-indigo-500 animate-pulse" />
              В работе: {tasks.filter((t) => t.status === 'PENDING' || t.status === 'PROCESSING').length}
              {completedCount > 0 && (
                <>
                  <span className="text-gray-600">·</span>
                  Завершено в этом списке: {completedCount}
                </>
              )}
            </div>
          )}

          <div className="space-y-3">
            {tasks.map((task) => {
              const isActive = task.status === 'PENDING' || task.status === 'PROCESSING'
              return (
                <div
                  key={task.taskId}
                  className={`rounded-xl border bg-gray-900 p-5 transition-colors ${
                    isActive
                      ? 'border-indigo-500/30 bg-indigo-500/5'
                      : task.status === 'COMPLETED'
                        ? 'border-emerald-500/20 bg-gray-900'
                        : 'border-red-500/20 bg-gray-900'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-sm text-gray-300 truncate" title={task.taskId}>
                        #{task.taskId.slice(0, 8)}…{task.taskId.slice(-4)}
                      </p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {task.status === 'PENDING' && 'В очереди'}
                        {task.status === 'PROCESSING' && 'Обрабатывается'}
                        {task.status === 'COMPLETED' && 'Завершено'}
                        {task.status === 'FAILED' && 'Ошибка'}
                      </p>
                      {task.status === 'PROCESSING' && task.startedAt ? (
                        <p className="text-xs text-indigo-400 mt-0.5">
                          В работе: {formatDuration(now - new Date(task.startedAt).getTime())}
                        </p>
                      ) : task.status === 'COMPLETED' && task.processingTime ? (
                        <p className="text-xs text-emerald-400 mt-0.5">
                          Обработано: {formatDuration(task.processingTime * 1000)}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {task.assignedNodeId && (
                        <span className="text-xs text-gray-500 font-mono" title="Worker">
                          {task.assignedNodeId.slice(0, 8)}
                        </span>
                      )}
                      {isActive && task.progressPct != null && (
                        <span className="text-xs text-gray-400">
                          {Math.round(task.progressPct)}%
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          task.status === 'PENDING'
                            ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                            : task.status === 'PROCESSING'
                              ? 'bg-indigo-500/20 text-indigo-400 border border-indigo-500/30'
                              : task.status === 'COMPLETED'
                                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                                : 'bg-red-500/20 text-red-400 border border-red-500/30'
                        }`}
                      >
                        {task.status}
                      </span>
                    </div>
                  </div>

                  {isActive && task.progressPct != null && (
                    <div className="mt-3">
                      <div className="flex justify-between items-center text-xs text-gray-500 mb-1">
                        <span>
                          {task.lastStage === "loading_audio" && "Загрузка аудио"}
                          {task.lastStage === "diarization" && "Диаризация"}
                          {task.lastStage === "transcribing" && "Транскрибация"}
                          {task.lastStage === "saving_result" && "Сохранение"}
                          {task.lastStage && !["loading_audio", "diarization", "transcribing", "saving_result"].includes(task.lastStage) && task.lastStage}
                        </span>
                        <span>{Math.round(task.progressPct)}%</span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-gray-800">
                        <div
                          className="h-1.5 rounded-full bg-indigo-500 transition-all duration-500"
                          style={{ width: `${Math.min(100, task.progressPct)}%` }}
                        />
                      </div>
                      {task.durationSeconds != null && task.durationSeconds > 0 && (
                        <p className="text-xs text-gray-500 mt-1">
                          Длительность: {(task.durationSeconds / 60).toFixed(1)} мин
                        </p>
                      )}
                    </div>
                  )}

                  {task.status === 'COMPLETED' && task.transcriptText && (
                    <div className="mt-4 pt-4 border-t border-gray-800">
                      <p className="text-xs text-gray-500 mb-2">Текст:</p>
                      <p className="text-sm text-gray-200 whitespace-pre-wrap line-clamp-4">
                        {task.transcriptText}
                      </p>
                    </div>
                  )}

                  {task.status === 'FAILED' && task.errorMessage && (
                    <div className="mt-4 pt-4 border-t border-gray-800">
                      <p className="text-xs text-gray-500 mb-2">Ошибка:</p>
                      <p className="text-sm text-red-400">{task.errorMessage}</p>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
