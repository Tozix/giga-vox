import type { HTMLAttributes } from 'react'

export function Skeleton({ className = '', ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={[
        'animate-pulse motion-reduce:animate-none rounded-[var(--radius-sm)] bg-surface-raised',
        className,
      ].join(' ')}
      {...rest}
    />
  )
}
