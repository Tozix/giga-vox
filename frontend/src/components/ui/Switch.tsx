import { useId } from 'react'

export interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  description?: string
  disabled?: boolean
  disabledReason?: string
  id?: string
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  disabledReason,
  id,
}: SwitchProps) {
  const autoId = useId()
  const switchId = id ?? autoId
  const descId = description || disabledReason ? `${switchId}-desc` : undefined

  return (
    <div className="min-w-0">
      <div
        className={[
          'flex items-start justify-between gap-3 py-1',
          disabled ? 'opacity-70' : '',
        ].join(' ')}
      >
        <label
          htmlFor={switchId}
          className={[
            'min-w-0 flex-1 select-none',
            disabled ? 'cursor-not-allowed' : 'cursor-pointer',
          ].join(' ')}
        >
          <span className="block text-sm font-medium text-foreground">{label}</span>
          {description && (
            <span id={descId} className="block text-xs text-muted-foreground mt-0.5 leading-relaxed">
              {description}
            </span>
          )}
        </label>

        <button
          id={switchId}
          type="button"
          role="switch"
          aria-checked={checked}
          aria-describedby={descId}
          disabled={disabled}
          onClick={() => {
            if (!disabled) onChange(!checked)
          }}
          className={[
            'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150 mt-0.5',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
            disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
            checked ? 'bg-primary border-primary' : 'bg-surface-raised border-border-strong',
          ].join(' ')}
        >
          <span
            aria-hidden="true"
            className={[
              'pointer-events-none inline-block h-4 w-4 rounded-full transition-transform duration-150',
              checked
                ? 'translate-x-5.5 bg-primary-foreground'
                : 'translate-x-1 bg-muted-foreground',
            ].join(' ')}
          />
        </button>
      </div>

      {disabled && disabledReason && (
        <p className="mt-1.5 text-xs text-warning bg-warning-soft border border-warning/25 rounded-[var(--radius-sm)] px-2.5 py-1.5">
          {disabledReason}
        </p>
      )}
    </div>
  )
}
