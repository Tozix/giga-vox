import { apiService } from '@/services/api'
import type { QueueStateResponse, TaskResponse } from '@/types/api'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

const POLL_INTERVAL_MS = 3000

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  if (hours > 0) {
    return `${hours}ч ${minutes % 60}м ${seconds % 60}с`
  }
  if (minutes > 0) {
    return `${minutes}м ${seconds % 60}с`
  }
  return `${seconds}с`
}

function formatFileSize(bytes: number | null): string {
  if (bytes == null) return '-'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function getStatusBadge(status: TaskResponse['status']) {
  const styles = {
    PENDING: 'bg-amber-500/20 text-amber-400 border-amber-500/30',
    PROCESSING: 'bg-indigo-500/20 text-indigo-400 border-indigo-500/30',
    COMPLETED: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
    FAILED: 'bg-red-500/20 text-red-400 border-red-500/30',
  }
  const labels = {
    PENDING: 'В очереди',
    PROCESSING: 'Обрабатывается',
    COMPLETED: 'Завершено',
    FAILED: 'Ошибка',
  }
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${styles[status]}`}>
      {labels[status]}
    </span>
  )
}

function getStageLabel(stage: string | null | undefined): string {
  const labels: Record<string, string> = {
    loading_audio: 'Загрузка аудио',
    diarization: 'Диаризация',
    transcribing: 'Транскрибация',
    saving_result: 'Сохранение',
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

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [])

  const fetchData = async () => {
    try {
      const [activeTasks, queue] = await Promise.all([
        apiService.getHistory(1, 100, 'PENDING,PROCESSING'),
        apiService.getQueueState(),
      ])
      setTasks(activeTasks.data)
      setQueueState(queue.nodes)
      setError('')
    } catch (e: any) {
      setError(e.response?.data?.message || 'Ошибка загрузки данных')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchData()
    const interval = setInterval(fetchData, POLL_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [])

  const processingTasks = tasks.filter((t) => t.status === 'PROCESSING')
  const pendingTasks = tasks.filter((t) => t.status === 'PENDING')

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Мониторинг задач</h1>
          <p className="mt-1 text-sm text-gray-500">
            Детальная информация о задачах в очереди и на выполнении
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
            onClick={fetchData}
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

      {/* Summary cards */}
      <div className="grid gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
          <p className="text-sm text-gray-500">Всего активных</p>
          <p className="text-2xl font-bold text-white mt-1">{tasks.length}</p>
        </div>
        <div className="rounded-xl border border-amber-500/20 bg-gray-900 p-4">
          <p className="text-sm text-gray-500">В очереди</p>
          <p className="text-2xl font-bold text-amber-400 mt-1">{pendingTasks.length}</p>
        </div>
        <div className="rounded-xl border border-indigo-500/20 bg-gray-900 p-4">
          <p className="text-sm text-gray-500">В обработке</p>
          <p className="text-2xl font-bold text-indigo-400 mt-1">{processingTasks.length}</p>
        </div>
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
          <p className="text-sm text-gray-500">Воркеров онлайн</p>
          <p className="text-2xl font-bold text-emerald-400 mt-1">{queueState.length}</p>
        </div>
      </div>

      {loading && tasks.length === 0 ? (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-12 text-center">
          <div className="h-10 w-10 rounded-full border-2 border-gray-700 border-t-indigo-500 animate-spin mx-auto mb-4" />
          <p className="text-gray-500">Загрузка данных мониторинга...</p>
        </div>
      ) : tasks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/50 p-12 text-center">
          <p className="text-gray-400 mb-2">Нет активных задач</p>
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
        <div className="rounded-xl border border-gray-800 bg-gray-900 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-800 bg-gray-900/50">
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Задача</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Статус</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Воркер</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Аудио</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Длит.</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Начато</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">В работе</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Этап</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-400 uppercase tracking-wider">Прогресс</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {tasks.map((task) => {
                  const duration = task.startedAt ? now - new Date(task.startedAt).getTime() : 0
                  const isProcessing = task.status === 'PROCESSING'

                  return (
                    <tr
                      key={task.taskId}
                      className={`hover:bg-gray-800/50 transition-colors ${
                        isProcessing ? 'bg-indigo-500/5' : ''
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div>
                          <p className="font-mono text-gray-200 truncate max-w-[150px]" title={task.taskId}>
                            {task.taskId.slice(0, 8)}…{task.taskId.slice(-4)}
                          </p>
                          <p className="text-xs text-gray-500 mt-0.5">
                            {new Date(task.createdAt).toLocaleTimeString('ru-RU')}
                          </p>
                        </div>
                      </td>
                      <td className="px-4 py-3">{getStatusBadge(task.status)}</td>
                      <td className="px-4 py-3">
                        {task.assignedNodeId ? (
                          <span className="font-mono text-indigo-400" title={task.assignedNodeId}>
                            {task.assignedNodeId.slice(0, 8)}…
                          </span>
                        ) : (
                          <span className="text-gray-600">-</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="max-w-[120px]">
                          {task.audioUrl ? (
                            <a
                              href={task.audioUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-indigo-400 hover:text-indigo-300 truncate block"
                              title={task.audioUrl}
                            >
                              {new URL(task.audioUrl). pathname.split('/').pop() || task.audioUrl.slice(0, 20)}
                            </a>
                          ) : task.filePath ? (
                            <span className="text-gray-400 truncate block" title={task.filePath}>
                              {task.filePath.split('/').pop()}
                            </span>
                          ) : (
                            <span className="text-gray-600">-</span>
                          )}
                          {task.fileSize != null && (
                            <p className="text-xs text-gray-500 mt-0.5">{formatFileSize(task.fileSize)}</p>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-gray-400">
                        {task.durationSeconds != null ? (
                          <span>{task.durationSeconds < 60 ? `${task.durationSeconds.toFixed(0)}с` : `${(task.durationSeconds / 60).toFixed(1)}м`}</span>
                        ) : (
                          <span className="text-gray-600">-</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {task.startedAt ? (
                          <span className="text-gray-400">
                            {new Date(task.startedAt).toLocaleTimeString('ru-RU')}
                          </span>
                        ) : (
                          <span className="text-gray-600">-</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {isProcessing && task.startedAt ? (
                          <span className="text-indigo-400 font-medium">
                            {formatDuration(duration)}
                          </span>
                        ) : (
                          <span className="text-gray-600">-</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-gray-400">
                        {getStageLabel(task.lastStage)}
                      </td>
                      <td className="px-4 py-3">
                        {task.progressPct != null ? (
                          <div className="flex items-center gap-2">
                            <div className="w-16 h-1.5 rounded-full bg-gray-700">
                              <div
                                className={`h-1.5 rounded-full ${
                                  task.status === 'FAILED' ? 'bg-red-500' : 'bg-indigo-500'
                                }`}
                                style={{ width: `${Math.min(100, task.progressPct)}%` }}
                              />
                            </div>
                            <span className="text-gray-400 text-xs">{Math.round(task.progressPct)}%</span>
                          </div>
                        ) : (
                          <span className="text-gray-600">-</span>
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

      {/* Queue state section */}
      {queueState.length > 0 && (
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-white">Состояние воркеров</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {queueState.map((node) => (
              <div
                key={node.nodeId}
                className="rounded-xl border border-gray-800 bg-gray-900 p-4"
              >
                <div className="flex items-center justify-between mb-3">
                  <p className="font-mono text-sm font-semibold text-indigo-400">{node.nodeId}</p>
                  <span className="text-xs text-gray-500">
                    {new Date(node.lastSeenAt).toLocaleTimeString('ru-RU')}
                  </span>
                </div>
                <div className="flex justify-between text-xs text-gray-500 mb-1">
                  <span>Задачи</span>
                  <span>{node.activeJobs} / {node.maxQueue}</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-gray-800 mb-3">
                  <div
                    className="h-1.5 rounded-full bg-indigo-500 transition-all"
                    style={{ width: `${Math.min(100, (node.activeJobs / node.maxQueue) * 100)}%` }}
                  />
                </div>
                {node.runningTaskIds.length > 0 && (
                  <div className="text-xs">
                    <p className="text-gray-500 mb-1">Выполняются:</p>
                    <div className="flex flex-wrap gap-1">
                      {node.runningTaskIds.map((taskId) => (
                        <span
                          key={taskId}
                          className="font-mono bg-indigo-500/10 text-indigo-400 px-1.5 py-0.5 rounded"
                          title={taskId}
                        >
                          {taskId.slice(0, 8)}…
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}