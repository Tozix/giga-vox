import type { HTMLAttributes, ReactNode } from 'react'

export type BadgeVariant = 'neutral' | 'primary' | 'success' | 'info' | 'warning' | 'destructive'

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant
  dot?: boolean
  icon?: ReactNode
}

const variantClasses: Record<BadgeVariant, string> = {
  neutral: 'bg-surface-raised text-muted-foreground border-border',
  primary: 'bg-primary-soft text-primary border-primary/30',
  success: 'bg-success-soft text-success border-success/30',
  info: 'bg-info-soft text-info border-info/30',
  warning: 'bg-warning-soft text-warning border-warning/30',
  destructive: 'bg-destructive-soft text-destructive border-destructive/30',
}

const dotClasses: Record<BadgeVariant, string> = {
  neutral: 'bg-muted-foreground',
  primary: 'bg-primary',
  success: 'bg-success',
  info: 'bg-info',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
}

export function Badge({
  variant = 'neutral',
  dot = false,
  icon,
  className = '',
  children,
  ...rest
}: BadgeProps) {
  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border whitespace-nowrap',
        variantClasses[variant],
        className,
      ].join(' ')}
      {...rest}
    >
      {dot && (
        <span
          className={['w-1.5 h-1.5 rounded-full shrink-0', dotClasses[variant]].join(' ')}
          aria-hidden="true"
        />
      )}
      {icon && <span className="inline-flex shrink-0">{icon}</span>}
      {children}
    </span>
  )
}
