import type { ReactNode } from 'react'

export interface TabItem<T extends string> {
  id: T
  label: string
  icon?: ReactNode
  badge?: number | string
  disabled?: boolean
}

export interface TabsProps<T extends string> {
  items: TabItem<T>[]
  value: T
  onChange: (value: T) => void
  className?: string
  ariaLabel?: string
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  className = '',
  ariaLabel = 'Переключение вкладок',
}: TabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={[
        'inline-flex flex-wrap items-center gap-1 p-1 rounded-[var(--radius-sm)] bg-surface-subtle border border-border',
        className,
      ].join(' ')}
    >
      {items.map((item) => {
        const active = item.id === value
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            className={[
              'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] text-xs font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              'disabled:opacity-45 disabled:cursor-not-allowed',
              active
                ? 'bg-surface text-foreground border border-border-strong'
                : 'text-muted-foreground hover:text-foreground border border-transparent',
            ].join(' ')}
          >
            {item.icon && <span className="inline-flex shrink-0">{item.icon}</span>}
            <span>{item.label}</span>
            {item.badge !== undefined && (
              <span
                className={[
                  'px-1.5 py-0.2 rounded-full text-[11px] tabular-nums',
                  active
                    ? 'bg-primary-soft text-primary'
                    : 'bg-surface-raised text-muted-foreground',
                ].join(' ')}
              >
                {item.badge}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
