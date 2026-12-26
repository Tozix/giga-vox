import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  Check,
  Copy,
  KeyRound,
  Plus,
  Power,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  Skeleton,
  useToast,
} from '@/components/ui'
import { apiService, extractApiError } from '@/services/api'
import type { ApiToken } from '@/types/api'
import { formatDateTime } from '@/utils/format'

function maskToken(token: string): string {
  if (token.length <= 16) return token
  return `${token.slice(0, 10)}••••••••${token.slice(-6)}`
}

export function TokensAdminView() {
  const toast = useToast()
  const queryClient = useQueryClient()

  const [createOpen, setCreateOpen] = useState(false)
  const [newTokenName, setNewTokenName] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [createdToken, setCreatedToken] = useState<ApiToken | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ApiToken | null>(null)

  const tokensQuery = useQuery({
    queryKey: ['admin', 'tokens'],
    queryFn: () => apiService.getTokens(),
  })

  const createMutation = useMutation({
    mutationFn: (name: string) => apiService.createToken({ name }),
    onSuccess: (created) => {
      setNewTokenName('')
      setNameError(null)
      setCreateOpen(false)
      setCreatedToken(created)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'tokens'] })
      toast.success('API-токен создан')
    },
    onError: (err) => {
      setNameError(extractApiError(err, 'Не удалось создать токен'))
    },
  })

  const toggleMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiService.updateToken(id, { isActive }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'tokens'] })
      toast.info(updated.isActive ? 'Токен активирован' : 'Токен деактивирован')
    },
    onError: (err) => {
      toast.error('Не удалось обновить статус токена', extractApiError(err))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiService.deleteToken(id),
    onSuccess: () => {
      setDeleteTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'tokens'] })
      toast.success('Токен удалён')
    },
    onError: (err) => {
      toast.error('Не удалось удалить токен', extractApiError(err))
    },
  })

  const handleCopy = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedId(key)
      toast.success('Токен скопирован в буфер обмена')
      setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 2000)
    } catch {
      toast.error('Не удалось скопировать токен')
    }
  }

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = newTokenName.trim()
    if (!trimmed) {
      setNameError('Укажите название токена (например, «CRM Интеграция»)')
      return
    }
    setNameError(null)
    createMutation.mutate(trimmed)
  }

  const tokens = tokensQuery.data ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
            API-токены
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Управление ключами доступа для внешних сервисов и скриптов
          </p>
        </div>

        <Button
          variant="primary"
          size="md"
          onClick={() => {
            setNameError(null)
            setCreateOpen(true)
          }}
          leftIcon={<Plus className="w-4 h-4" />}
        >
          Создать токен
        </Button>
      </div>

      {tokensQuery.isError && (
        <div
          role="alert"
          className="rounded-[var(--radius-md)] border border-destructive/40 bg-destructive-soft p-4 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-sm text-destructive">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{extractApiError(tokensQuery.error, 'Не удалось загрузить токены')}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void tokensQuery.refetch()}>
            Повторить
          </Button>
        </div>
      )}

      {tokensQuery.isLoading ? (
        <Card className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </Card>
      ) : tokens.length === 0 ? (
        <Card>
          <EmptyState
            icon={<KeyRound className="w-5 h-5" />}
            title="API-токенов пока нет"
            description="Создайте первый токен для подключения CRM, телефонии или пакетных скриптов."
            action={
              <Button
                variant="primary"
                size="sm"
                onClick={() => setCreateOpen(true)}
                leftIcon={<Plus className="w-4 h-4" />}
              >
                Создать первый токен
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          {/* Desktop Table */}
          <Card padding="none" className="hidden md:block overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-surface-subtle border-b border-border text-xs font-medium text-muted-foreground">
                    <th className="py-3 px-4">Название</th>
                    <th className="py-3 px-4">Токен</th>
                    <th className="py-3 px-4">Статус</th>
                    <th className="py-3 px-4 text-right">Создан</th>
                    <th className="py-3 px-4 text-right">Действия</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {tokens.map((item) => (
                    <tr key={item.id} className="hover:bg-surface-raised/50 transition-colors">
                      <td className="py-3 px-4 font-medium text-foreground">
                        {item.name || 'Без названия'}
                      </td>
                      <td className="py-3 px-4">
                        <div className="inline-flex items-center gap-2">
                          <code className="text-xs font-mono text-muted-foreground bg-surface-subtle border border-border px-2 py-0.5 rounded-[6px]">
                            {maskToken(item.token)}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopy(item.token, item.id)}
                            aria-label={`Скопировать токен ${item.name || item.id}`}
                            className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-muted-foreground hover:text-foreground hover:bg-surface-raised transition-colors cursor-pointer"
                          >
                            {copiedId === item.id ? (
                              <Check className="w-3.5 h-3.5 text-success" aria-hidden="true" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <Badge variant={item.isActive ? 'success' : 'neutral'} dot>
                          {item.isActive ? 'Активен' : 'Отключён'}
                        </Badge>
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-muted-foreground whitespace-nowrap">
                        {formatDateTime(item.createdAt)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            loading={
                              toggleMutation.isPending && toggleMutation.variables?.id === item.id
                            }
                            onClick={() =>
                              toggleMutation.mutate({ id: item.id, isActive: !item.isActive })
                            }
                            leftIcon={<Power className="w-3.5 h-3.5" />}
                          >
                            {item.isActive ? 'Отключить' : 'Включить'}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Удалить токен ${item.name || item.id}`}
                            onClick={() => setDeleteTarget(item)}
                            className="text-muted-foreground hover:text-destructive hover:bg-destructive-soft"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Mobile Cards */}
          <div className="md:hidden space-y-2.5">
            {tokens.map((item) => (
              <Card key={item.id} padding="sm" className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-foreground truncate">
                      {item.name || 'Без названия'}
                    </h3>
                    <p className="text-xs font-mono tabular-nums text-muted-foreground mt-0.5">
                      {formatDateTime(item.createdAt)}
                    </p>
                  </div>
                  <Badge variant={item.isActive ? 'success' : 'neutral'} dot>
                    {item.isActive ? 'Активен' : 'Отключён'}
                  </Badge>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-[6px] bg-surface-subtle border border-border px-2.5 py-1.5">
                  <code className="text-xs font-mono text-muted-foreground truncate">
                    {maskToken(item.token)}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy(item.token, item.id)}
                    aria-label="Скопировать токен"
                    className="p-1 text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                  >
                    {copiedId === item.id ? (
                      <Check className="w-3.5 h-3.5 text-success" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                  <Button
                    variant="outline"
                    size="sm"
                    loading={toggleMutation.isPending && toggleMutation.variables?.id === item.id}
                    onClick={() =>
                      toggleMutation.mutate({ id: item.id, isActive: !item.isActive })
                    }
                  >
                    {item.isActive ? 'Отключить' : 'Включить'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteTarget(item)}
                    className="text-destructive hover:bg-destructive-soft"
                  >
                    Удалить
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      {/* Create Token Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Новый API-токен"
        description="Токен предоставляет доступ к эндпоинтам транскрибации в рамках своей изолированной области задач."
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setCreateOpen(false)}>
              Отмена
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={createMutation.isPending}
              onClick={() => {
                const trimmed = newTokenName.trim()
                if (!trimmed) {
                  setNameError('Укажите название токена')
                  return
                }
                createMutation.mutate(trimmed)
              }}
            >
              Создать
            </Button>
          </>
        }
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <Input
            label="Название интеграции"
            placeholder="Например: Call-центр Asterisk"
            value={newTokenName}
            onChange={(e) => {
              setNewTokenName(e.target.value)
              setNameError(null)
            }}
            error={nameError ?? undefined}
            autoFocus
            required
          />
        </form>
      </Modal>

      {/* Reveal Newly Created Token Modal (One-time display) */}
      <Modal
        open={Boolean(createdToken)}
        onClose={() => setCreatedToken(null)}
        title="Токен успешно создан"
        description="Сохраните ключ сейчас — в списке токенов он отображается в замаскированном виде."
        size="md"
        footer={
          <Button variant="primary" size="sm" onClick={() => setCreatedToken(null)}>
            Готово, я сохранил токен
          </Button>
        }
      >
        {createdToken && (
          <div className="space-y-4">
            <div className="rounded-[var(--radius-sm)] border border-warning/35 bg-warning-soft p-3 flex items-start gap-2.5 text-xs text-warning">
              <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                Передавайте токен только в заголовке <code className="font-mono">Authorization: Bearer</code>. Никогда не добавляйте его в URL.
              </span>
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Ключ для «{createdToken.name}»
              </span>
              <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-border bg-surface-subtle p-3">
                <code className="text-xs font-mono text-foreground break-all flex-1 select-all">
                  {createdToken.token}
                </code>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleCopy(createdToken.token, 'created')}
                  leftIcon={
                    copiedId === 'created' ? (
                      <Check className="w-3.5 h-3.5 text-success" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )
                  }
                >
                  {copiedId === 'created' ? 'Скопировано' : 'Копировать'}
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Confirmation Modal (no window.confirm) */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Удалить API-токен?"
        description="Все внешние интеграции, использующие этот ключ, немедленно получат ответ 401 Unauthorized."
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
              Отмена
            </Button>
            <Button
              variant="destructive"
              size="sm"
              loading={deleteMutation.isPending}
              onClick={() => {
                if (deleteTarget) deleteMutation.mutate(deleteTarget.id)
              }}
            >
              Удалить безвозвратно
            </Button>
          </>
        }
      >
        {deleteTarget && (
          <div className="rounded-[var(--radius-sm)] border border-border bg-surface-subtle p-3 text-sm space-y-1">
            <p className="font-medium text-foreground">{deleteTarget.name || 'Без названия'}</p>
            <p className="text-xs font-mono text-muted-foreground">
              {maskToken(deleteTarget.token)}
            </p>
          </div>
        )}
      </Modal>
    </div>
  )
}
