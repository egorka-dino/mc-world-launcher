import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { clsx } from 'clsx'

const tones = {
  ok: 'text-accent',
  warn: 'text-accent-2',
  error: 'text-danger-text',
  idle: 'text-muted',
  busy: 'text-accent-3',
}
export function Status({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) {
  return (
    <span className={`inline-flex items-baseline gap-2 text-sm ${tones[tone]}`}>
      <i aria-hidden className="size-2.5 shrink-0 rounded-[2px] bg-current" />
      {children}
    </span>
  )
}

/** A status that an icon carries: the word is the hover tooltip and the accessible text. */
export function StatusIcon({
  icon: Icon,
  label,
  tone,
  size = 14,
  spin = false,
  className,
}: {
  icon: LucideIcon
  label: string
  tone: keyof typeof tones
  size?: number
  spin?: boolean
  className?: string
}) {
  return (
    <span title={label} className={clsx('status-icon', tones[tone], className)}>
      <Icon size={size} strokeWidth={2} aria-hidden className={spin ? 'animate-spin' : undefined} />
      <span className="sr-only">{label}</span>
    </span>
  )
}
