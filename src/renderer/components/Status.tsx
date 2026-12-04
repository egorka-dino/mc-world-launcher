import type { ReactNode } from 'react'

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
