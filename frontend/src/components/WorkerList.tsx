import type { WorkerNode, WorkerQueueState } from '@/types/api'
import dayjs from 'dayjs'

interface WorkerListProps {
  workers: WorkerNode[]
  queueState?: WorkerQueueState[]
}

const statusStyles: Record<string, string> = {
  ONLINE: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
  DRAINING: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
  OFFLINE: 'bg-gray-700/30 text-gray-500 border-gray-700',
}

export const WorkerList = ({ workers, queueState = [] }: WorkerListProps) => (
  <div className="space-y-4">
    <h2 className="text-lg font-semibold text-white">Воркеры</h2>

    {workers.length === 0 ? (
      <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/50 py-10 text-center">
        <svg className="mx-auto h-8 w-8 text-gray-700 mb-2" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M5.25 14.25h13.5m-13.5 0a3 3 0 01-3-3m3 3a3 3 0 100 6h13.5a3 3 0 100-6m-16.5-3a3 3 0 013-3h13.5a3 3 0 013 3m-19.5 0a4.5 4.5 0 01.9-2.7L5.737 5.1a3.375 3.375 0 012.7-1.35h7.126c1.062 0 2.062.5 2.7 1.35l2.587 3.45a4.5 4.5 0 01.9 2.7m0 0a3 3 0 01-3 3m0 3h.008v.008h-.008v-.008zm0-6h.008v.008h-.008v-.008zm-3 6h.008v.008h-.008v-.008zm0-6h.008v.008h-.008v-.008z" />
        </svg>
        <p className="text-sm text-gray-600">Нет подключённых воркеров</p>
      </div>
    ) : (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {workers.map((w) => {
          const load = w.maxQueue > 0 ? (w.activeJobs / w.maxQueue) * 100 : 0
          const qState = queueState.find((q) => q.nodeId === w.nodeId)
          return (
            <div key={w.id} className="rounded-xl border border-gray-800 bg-gray-900 p-4 space-y-3">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-mono text-sm font-semibold text-indigo-400">{w.nodeId}</p>
                  <p className="text-xs text-gray-600">v{w.version || '?'}</p>
                </div>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${statusStyles[w.status] ?? statusStyles.OFFLINE}`}>
                  {w.status}
                </span>
              </div>

              <div>
                <div className="flex justify-between text-xs text-gray-500 mb-1">
                  <span>Задачи</span>
                  <span>{w.activeJobs} / {w.maxQueue}</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-gray-800">
                  <div
                    className="h-1.5 rounded-full bg-indigo-500 transition-all duration-500"
                    style={{ width: `${Math.min(load, 100)}%` }}
                  />
                </div>
              </div>

              {qState && qState.runningTaskIds.length > 0 && (
                <div className="text-xs">
                  <p className="text-gray-600 uppercase tracking-wider mb-1">В работе:</p>
                  <div className="flex flex-wrap gap-1">
                    {qState.runningTaskIds.map((taskId) => (
                      <span key={taskId} className="font-mono bg-indigo-500/10 text-indigo-400 px-1.5 py-0.5 rounded">
                        {taskId.slice(0, 8)}…
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <p className="text-gray-600 uppercase tracking-wider">CPU</p>
                  <p className="font-medium text-gray-400">{w.capacityCpu ?? '-'} cores</p>
                </div>
                <div>
                  <p className="text-gray-600 uppercase tracking-wider">RAM</p>
                  <p className="font-medium text-gray-400">
                    {w.capacityMemMb ? `${(w.capacityMemMb / 1024).toFixed(1)} GB` : '-'}
                  </p>
                </div>
              </div>

              <p className="text-[10px] text-gray-700">
                Пинг: {dayjs(w.lastSeenAt).format('HH:mm:ss')}
              </p>
            </div>
          )
        })}
      </div>
    )}
  </div>
)
