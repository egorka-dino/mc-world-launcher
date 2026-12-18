import { ArrowUpCircle, X } from 'lucide-react'
import type { UpdateState } from '@shared/update'
import { t } from '../i18n/t'
import { IconButton } from './ui/Button'
import { UpdateAction } from './UpdateAction'

/** The states that show a banner on the play screen (DESIGN §5.9); everything else is Settings only. */
export function updateBannerState(update: UpdateState | undefined): Extract<UpdateState, { kind: 'ready' | 'manual' }> | undefined {
  return update?.kind === 'ready' || update?.kind === 'manual' ? update : undefined
}

export function UpdateBanner({
  update,
  onApply,
  onDownload,
  onDismiss,
}: {
  update: Extract<UpdateState, { kind: 'ready' | 'manual' }>
  onApply(): void
  onDownload(): void
  onDismiss(): void
}) {
  const ready = update.kind === 'ready'
  const blocked = ready && !update.canApplyNow
  return (
    <section
      role="status"
      className="mx-[var(--window-gutter)] mb-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-accent-3 bg-panel px-4 py-2 min-[900px]:flex-nowrap"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <ArrowUpCircle size={20} aria-hidden className="mt-0.5 shrink-0 text-accent-3" />
        <div>
          <p className="font-semibold">{t(ready ? 'update.readyTitle' : 'update.manualTitle', { version: update.version })}</p>
          {!update.notes?.length && <p className="text-sm text-text-soft">{t(ready ? 'update.readyBody' : 'update.manualBody')}</p>}
          {blocked && <p className="text-sm text-accent-2">{t(update.notes?.length ? 'update.waitForGame' : 'update.busy')}</p>}
        </div>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <UpdateAction key={update.version} update={update} primary className="px-3 text-sm" onConfirm={ready ? onApply : onDownload} />
        {ready && (
          <IconButton label={t('common.close')} onClick={onDismiss}>
            <X size={18} aria-hidden />
          </IconButton>
        )}
      </div>
    </section>
  )
}
