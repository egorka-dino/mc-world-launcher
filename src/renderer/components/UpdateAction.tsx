import { useState } from 'react'
import type { UpdateState } from '@shared/update'
import { t } from '../i18n/t'
import { ReleaseNotesDialog } from './ReleaseNotesDialog'
import { Button } from './ui/Button'

export function UpdateAction({ update, onConfirm, primary, className }: {
  update: Extract<UpdateState, { kind: 'ready' | 'manual' }>
  onConfirm(): void
  primary?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const ready = update.kind === 'ready'
  const disabled = ready && !update.canApplyNow
  const confirmLabel = t(ready ? 'update.apply' : 'update.download')
  const notes = update.notes?.length ? update.notes : undefined
  const close = () => setOpen(false)

  if (!notes) {
    return (
      <Button variant={ready || primary ? 'primary' : 'default'} disabled={disabled} onClick={onConfirm} className={className}>
        {confirmLabel}
      </Button>
    )
  }
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)} className={className}>
        {t('update.review')}
      </Button>
      {open && (
        <ReleaseNotesDialog title={t('update.offerTitle')} notes={notes} onDismiss={close}>
          <Button onClick={close}>{t('update.later')}</Button>
          <Button variant="primary" disabled={disabled} onClick={() => {
            close()
            onConfirm()
          }}>
            {confirmLabel}
          </Button>
        </ReleaseNotesDialog>
      )}
    </>
  )
}
