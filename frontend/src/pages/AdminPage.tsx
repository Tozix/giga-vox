import { WorkerList } from '@/components/WorkerList'
import { apiService } from '@/services/api'
import type { ApiToken, QueueStateResponse, WorkerNode } from '@/types/api'
import dayjs from 'dayjs'
import { FormEvent, useEffect, useState } from 'react'

export const AdminPage = () => {
  const [tokens, setTokens] = useState<ApiToken[]>([])
  const [workers, setWorkers] = useState<WorkerNode[]>([])
  const [queueState, setQueueState] = useState<QueueStateResponse['nodes']>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)

  const [editToken, setEditToken] = useState<ApiToken | null>(null)
  const [editName, setEditName] = useState('')
  const [editActive, setEditActive] = useState(true)

  const [copiedId, setCopiedId] = useState<string | null>(null)

  useEffect(() => {
    loadTokens()
    loadWorkers()
    const interval = setInterval(loadWorkers, 15_000)
    return () => clearInterval(interval)
  }, [])

  const loadTokens = async () => {
    try {
      setLoading(true)
      setTokens(await apiService.getTokens())
      setError('')
    } catch (err: any) {
      setError(err.response?.data?.message || 'Ошибка загрузки токенов')
    } finally {
      setLoading(false)
    }
  }

  const loadWorkers = async () => {
    try {
      const [workersRes, queueRes] = await Promise.all([
        apiService.getWorkers(),
        apiService.getQueueState(),
      ])
      setWorkers(workersRes.data)
      setQueueState(queueRes.nodes)
    } catch { /* silent */ }
  }

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault()
    if (!newName.trim()) return
    try {
      setCreating(true)
      const created = await apiService.createToken({ name: newName })
      setTokens((prev) => [created, ...prev])
      setNewName('')
      setShowCreate(false)
    } catch (err: any) {
      setError(err.response?.data?.message || 'Ошибка создания токена')
    } finally {
      setCreating(false)
    }
  }

  const startEdit = (t: ApiToken) => {
    setEditToken(t)
    setEditName(t.name ?? '')
    setEditActive(t.isActive)
  }

  const handleUpdate = async (e: FormEvent) => {
    e.preventDefault()
    if (!editToken) return
    try {
      const updated = await apiService.updateToken(editToken.id, { name: editName, isActive: editActive })
      setTokens((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setEditToken(null)
    } catch (err: any) {
      setError(err.response?.data?.message || 'Ошибка обновления')
    }
  }

  const handleDelete = async (id: string) => {
    if (!confirm('Удалить этот токен? Действие необратимо.')) return
    try {
      await apiService.deleteToken(id)
      setTokens((prev) => prev.filter((t) => t.id !== id))
    } catch (err: any) {
      setError(err.response?.data?.message || 'Ошибка удаления')
    }
  }

  const copy = async (text: string, id: string) => {
    await navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 2000)
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="h-10 w-10 rounded-full border-4 border-gray-700 border-t-indigo-500 animate-spin" />
      </div>
    )
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">API Токены</h1>
          <p className="mt-1 text-sm text-gray-500">Управление токенами доступа к транскрибации</p>
        </div>
        <button
          onClick={() => { setShowCreate(!showCreate); setError('') }}
          className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            showCreate
              ? 'bg-gray-800 text-gray-400 hover:text-gray-300'
              : 'bg-indigo-600 text-white hover:bg-indigo-500'
          }`}
        >
          {showCreate ? 'Отмена' : 'Создать токен'}
        </button>
      </div>

      {error && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/20 px-4 py-3">
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {/* Create form */}
      {showCreate && (
        <form onSubmit={handleCreate} className="rounded-xl border border-gray-800 bg-gray-900 p-5 space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-400 mb-1.5">Название токена</label>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Например: Production API"
              className="w-full rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2.5 text-sm text-gray-200 placeholder-gray-600 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none transition-colors"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={creating || !newName.trim()}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50 transition-colors"
            >
              {creating ? 'Создание...' : 'Создать'}
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-medium text-gray-400 hover:text-gray-300 transition-colors"
            >
              Отмена
            </button>
          </div>
        </form>
      )}

      {/* Token list */}
      {tokens.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/50 py-12 text-center">
          <svg className="mx-auto h-8 w-8 text-gray-700 mb-2" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
          </svg>
          <p className="text-sm text-gray-600">Нет токенов. Создайте первый.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {tokens.map((token) => (
            <div
              key={token.id}
              className="rounded-xl border border-gray-800 bg-gray-900 p-4 flex flex-col sm:flex-row sm:items-center gap-4"
            >
              {editToken?.id === token.id ? (
                /* Edit mode */
                <form onSubmit={handleUpdate} className="flex-1 flex flex-col sm:flex-row gap-3 items-start sm:items-center">
                  <input
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="flex-1 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-sm text-gray-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
                  />
                  <label className="flex items-center gap-2 text-sm text-gray-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editActive}
                      onChange={(e) => setEditActive(e.target.checked)}
                      className="h-4 w-4 rounded border-gray-600 bg-gray-800 text-indigo-600 focus:ring-indigo-500"
                    />
                    Активен
                  </label>
                  <div className="flex gap-2">
                    <button type="submit" className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition-colors">
                      Сохранить
                    </button>
                    <button type="button" onClick={() => setEditToken(null)} className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-400 hover:text-gray-300 transition-colors">
                      Отмена
                    </button>
                  </div>
                </form>
              ) : (
                /* View mode */
                <>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <p className="text-sm font-medium text-gray-200 truncate">{token.name ?? `Token #${token.id}`}</p>
                      <span className={`shrink-0 inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        token.isActive
                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                          : 'bg-gray-700/30 text-gray-500 border-gray-700'
                      }`}>
                        {token.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="text-xs text-gray-600 font-mono truncate max-w-[200px]">{token.token}</code>
                      <button
                        onClick={() => copy(token.token, token.id)}
                        className={`shrink-0 text-xs rounded px-2 py-0.5 transition-colors ${
                          copiedId === token.id
                            ? 'bg-emerald-500/10 text-emerald-400'
                            : 'bg-gray-800 text-gray-500 hover:text-gray-400'
                        }`}
                      >
                        {copiedId === token.id ? 'OK' : 'Copy'}
                      </button>
                    </div>
                    <p className="text-[10px] text-gray-700 mt-1">
                      Создан {dayjs(token.createdAt).format('DD.MM.YYYY HH:mm')}
                    </p>
                  </div>
                  <div className="flex gap-2 shrink-0">
                    <button
                      onClick={() => startEdit(token)}
                      className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-400 hover:text-gray-300 transition-colors"
                    >
                      Изменить
                    </button>
                    <button
                      onClick={() => handleDelete(token.id)}
                      className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-red-400 hover:text-red-300 transition-colors"
                    >
                      Удалить
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Workers */}
      <WorkerList workers={workers} queueState={queueState} />
    </div>
  )
}
