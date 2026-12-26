import { useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  Activity,
  AudioLines,
  BarChart3,
  BookOpen,
  KeyRound,
  ListChecks,
  LogOut,
  Menu,
  Mic,
  Moon,
  Sun,
  X,
} from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { useTheme } from '@/context/ThemeContext'
import { config } from '@/config'
import { ClusterStatusIndicator } from '@/features/workers/ClusterStatusIndicator'
import { useClusterCapabilities } from '@/features/workers/useClusterCapabilities'

interface NavItem {
  to: string
  label: string
  icon: typeof Mic
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Транскрибация', icon: Mic },
  { to: '/tasks', label: 'Задачи и история', icon: ListChecks },
  { to: '/monitoring', label: 'Воркеры', icon: Activity },
  { to: '/statistics', label: 'Статистика', icon: BarChart3 },
  { to: '/admin', label: 'API-токены', icon: KeyRound },
  { to: '/docs', label: 'Документация API', icon: BookOpen },
]

export function Layout({ children }: { children: ReactNode }) {
  const { isAuthenticated, username, logout } = useAuth()
  const { theme, toggleTheme } = useTheme()
  const location = useLocation()
  const navigate = useNavigate()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  const {
    data: capabilities,
    isLoading: capLoading,
    isError: capError,
  } = useClusterCapabilities(isAuthenticated)

  if (!isAuthenticated || location.pathname === '/login') {
    return <>{children}</>
  }

  const handleLogout = () => {
    logout()
    navigate('/login')
  }

  const isActive = (path: string) => {
    if (path === '/') return location.pathname === '/'
    return location.pathname.startsWith(path)
  }

  const renderNavLinks = (onNavigate?: () => void) => (
    <nav aria-label="Основная навигация" className="space-y-1">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon
        const active = isActive(item.to)
        return (
          <Link
            key={item.to}
            to={item.to}
            onClick={onNavigate}
            aria-current={active ? 'page' : undefined}
            className={[
              'flex items-center gap-2.5 px-3 py-2 rounded-[var(--radius-sm)] text-sm font-medium transition-colors duration-150',
              active
                ? 'bg-primary-soft text-primary border border-primary/25'
                : 'text-muted-foreground hover:text-foreground hover:bg-surface-raised border border-transparent',
            ].join(' ')}
          >
            <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">{item.label}</span>
          </Link>
        )
      })}
    </nav>
  )

  return (
    <div className="min-h-[100dvh] bg-background text-foreground flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-62 lg:shrink-0 lg:sticky lg:top-0 lg:h-[100dvh] bg-surface-subtle border-r border-border">
        <div className="px-4 h-16 flex items-center justify-between border-b border-border shrink-0">
          <Link to="/" className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-[var(--radius-sm)] bg-primary text-primary-foreground flex items-center justify-center shrink-0">
              <AudioLines className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold tracking-[-0.015em] text-foreground truncate">
                {config.appTitle}
              </span>
              <span className="block text-[11px] font-mono text-muted-foreground">
                GigaAM v4 · CPU
              </span>
            </span>
          </Link>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
            className="w-8 h-8 inline-flex items-center justify-center rounded-[var(--radius-sm)] text-muted-foreground hover:text-foreground hover:bg-surface-raised transition-colors cursor-pointer shrink-0"
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4 flex flex-col justify-between gap-6">
          {renderNavLinks()}

          <div className="space-y-3">
            <ClusterStatusIndicator
              capabilities={capabilities}
              isLoading={capLoading}
              isError={capError}
            />

            <div className="pt-3 border-t border-border flex items-center justify-between gap-2 px-1">
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground truncate">
                  {username || 'Администратор'}
                </p>
                <p className="text-[11px] text-muted-foreground">Локальная сессия</p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                aria-label="Выйти из системы"
                title="Выйти"
                className="w-8 h-8 inline-flex items-center justify-center rounded-[var(--radius-sm)] text-muted-foreground hover:text-destructive hover:bg-destructive-soft transition-colors cursor-pointer shrink-0"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile Topbar */}
      <header className="lg:hidden sticky top-0 z-30 h-14 px-4 bg-surface-subtle/95 backdrop-blur border-b border-border flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Открыть меню навигации"
            className="w-9 h-9 inline-flex items-center justify-center rounded-[var(--radius-sm)] text-foreground hover:bg-surface-raised transition-colors cursor-pointer shrink-0"
          >
            <Menu className="w-5 h-5" aria-hidden="true" />
          </button>
          <Link to="/" className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-[6px] bg-primary text-primary-foreground flex items-center justify-center shrink-0">
              <AudioLines className="w-4 h-4" aria-hidden="true" />
            </span>
            <span className="text-sm font-semibold tracking-[-0.015em] truncate">
              {config.appTitle}
            </span>
          </Link>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <ClusterStatusIndicator
            capabilities={capabilities}
            isLoading={capLoading}
            isError={capError}
            compact
          />
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
            className="w-8 h-8 inline-flex items-center justify-center rounded-[var(--radius-sm)] text-muted-foreground hover:text-foreground hover:bg-surface-raised transition-colors cursor-pointer"
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex bg-overlay"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false)
          }}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Меню навигации"
            className="w-72 max-w-[85vw] h-[100dvh] bg-surface-subtle border-r border-border flex flex-col"
          >
            <div className="h-14 px-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-[6px] bg-primary text-primary-foreground flex items-center justify-center">
                  <AudioLines className="w-4 h-4" aria-hidden="true" />
                </span>
                <span className="text-sm font-semibold">{config.appTitle}</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Закрыть меню"
                className="w-8 h-8 inline-flex items-center justify-center rounded-[var(--radius-sm)] text-muted-foreground hover:text-foreground hover:bg-surface-raised cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 flex flex-col justify-between gap-6">
              {renderNavLinks(() => setMobileMenuOpen(false))}

              <div className="space-y-3">
                <ClusterStatusIndicator
                  capabilities={capabilities}
                  isLoading={capLoading}
                  isError={capError}
                />
                <div className="pt-3 border-t border-border flex items-center justify-between gap-2 px-1">
                  <span className="text-xs font-medium text-foreground truncate">
                    {username || 'Администратор'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false)
                      handleLogout()
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-[var(--radius-sm)] text-xs font-medium text-destructive hover:bg-destructive-soft transition-colors cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                    Выйти
                  </button>
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 min-w-0">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">{children}</div>
      </main>
    </div>
  )
}
