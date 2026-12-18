import { useId, useRef } from 'react'
import type { ReactNode } from 'react'
import type { ReleaseNote } from '@shared/update'
import { Overlay } from './ui/Overlay'

export function ReleaseNotesDialog({ title, notes, onDismiss, children }: {
  title: string
  notes: ReleaseNote[]
  onDismiss(): void
  children: ReactNode
}) {
  const titleId = useId()
  const heading = useRef<HTMLHeadingElement>(null)

  return (
    <Overlay aria-labelledby={titleId} initialFocus={heading} onDismiss={onDismiss} className="w-[30rem]">
      <div className="flex max-h-[calc(100dvh-32px)] flex-col">
        <h2 id={titleId} ref={heading} tabIndex={-1} className="px-5 pt-4 pb-3 text-xl font-bold outline-none!">
          {title}
        </h2>
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={titleId}
          className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-4 [scrollbar-gutter:stable]"
        >
          <div className="divide-y divide-border">
            {notes.map(({ version, changes }) => (
              <section key={version} className="py-3 first:pt-0 last:pb-0">
                <h3 className="mb-1.5 font-mono text-sm font-medium text-text-soft">{version}</h3>
                <ul className="list-disc space-y-1 pl-5 text-pretty marker:text-accent-3">
                  {changes.map((change, index) => <li key={index}>{change}</li>)}
                </ul>
              </section>
            ))}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
          {children}
        </div>
      </div>
    </Overlay>
  )
}
