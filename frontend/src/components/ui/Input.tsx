import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react'

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string
  hint?: string
  error?: string
  leftIcon?: ReactNode
  rightElement?: ReactNode
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, leftIcon, rightElement, id, className = '', ...rest },
  ref,
) {
  const autoId = useId()
  const inputId = id ?? autoId
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined

  return (
    <div className="space-y-1.5 min-w-0">
      {label && (
        <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
          {label}
        </label>
      )}
      <div
        className={[
          'flex items-center h-10 rounded-[var(--radius-sm)] border bg-surface-raised px-3 gap-2',
          'transition-colors duration-150',
          'focus-within:ring-2 focus-within:ring-ring focus-within:border-primary',
          error ? 'border-destructive' : 'border-border hover:border-border-strong',
        ].join(' ')}
      >
        {leftIcon && (
          <span className="text-muted-foreground shrink-0 inline-flex" aria-hidden="true">
            {leftIcon}
          </span>
        )}
        <input
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={[
            'w-full min-w-0 bg-transparent text-sm text-foreground placeholder:text-muted-foreground',
            'focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed',
            className,
          ].join(' ')}
          {...rest}
        />
        {rightElement && <div className="shrink-0 flex items-center">{rightElement}</div>}
      </div>
      {error && (
        <p id={`${inputId}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {!error && hint && (
        <p id={`${inputId}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  )
})
