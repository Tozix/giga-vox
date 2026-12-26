import { useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { AlertCircle, AudioLines, Lock, Moon, Sun, User } from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { useTheme } from '@/context/ThemeContext'
import { config } from '@/config'
import { extractApiError } from '@/services/api'
import { Button, Card, Input } from '@/components/ui'

export function LoginView() {
  const { login } = useAuth()
  const { theme, toggleTheme } = useTheme()
  const navigate = useNavigate()
  const location = useLocation()

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const from = (location.state as { from?: string } | null)?.from || '/'

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const cleanUser = username.trim()
    if (!cleanUser || !password) {
      setError('Введите имя пользователя и пароль')
      return
    }

    setError(null)
    setSubmitting(true)
    try {
      await login(cleanUser, password)
      navigate(from, { replace: true })
    } catch (err) {
      setError(extractApiError(err, 'Неверное имя пользователя или пароль'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-[100dvh] bg-background text-foreground flex flex-col">
      <div className="flex justify-end p-4">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
          className="w-9 h-9 inline-flex items-center justify-center rounded-[var(--radius-sm)] border border-border bg-surface text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          {theme === 'dark' ? (
            <Sun className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Moon className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
      </div>

      <div className="flex-1 flex items-center justify-center px-4 pb-12">
        <div className="w-full max-w-md space-y-6">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2.5">
              <span className="w-10 h-10 rounded-[var(--radius-sm)] bg-primary text-primary-foreground flex items-center justify-center">
                <AudioLines className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
              </span>
              <div>
                <h1 className="text-xl font-semibold tracking-[-0.02em] text-foreground">
                  {config.appTitle}
                </h1>
                <p className="text-xs font-mono text-muted-foreground">
                  GigaAM v4 · CPU Speech Studio
                </p>
              </div>
            </div>
            <p className="text-sm text-muted-foreground leading-relaxed">
              Войдите в рабочее пространство для расшифровки аудио, управления кластером воркеров и API-токенами.
            </p>
          </div>

          <Card padding="lg">
            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-[var(--radius-sm)] border border-destructive/40 bg-destructive-soft px-3.5 py-2.5 text-sm text-destructive"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <Input
                label="Имя пользователя"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="admin"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                leftIcon={<User className="w-4 h-4" />}
                required
              />

              <Input
                label="Пароль"
                name="password"
                type="password"
                autoComplete="current-password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                leftIcon={<Lock className="w-4 h-4" />}
                required
              />

              <div className="pt-1">
                <Button type="submit" variant="primary" size="lg" loading={submitting} className="w-full">
                  {submitting ? 'Вход в систему…' : 'Войти в студию'}
                </Button>
              </div>
            </form>
          </Card>

          <p className="text-xs text-muted-foreground text-center">
            Распределённая транскрибация · Sherpa-ONNX CPU Engine
          </p>
        </div>
      </div>
    </div>
  )
}
