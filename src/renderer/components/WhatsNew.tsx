import { useState } from 'react'
import type { WhatsNew as WhatsNewInfo } from '@shared/update'
import type { LauncherBridge } from '@shared/ipc'
import { invoke } from '../bridge'
import { t } from '../i18n/t'
import { ReleaseNotesDialog } from './ReleaseNotesDialog'
import { Button } from './ui/Button'

export function WhatsNew({ release, update, onDismiss }: {
  release: WhatsNewInfo
  update: LauncherBridge['update']
  onDismiss(): void
}) {
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  async function dismiss() {
    if (saving) return
    setSaving(true)
    setFailed(false)
    const result = await invoke(update.dismissWhatsNew)
    if (result.ok) onDismiss()
    else {
      setSaving(false)
      setFailed(true)
    }
  }

  return (
    <ReleaseNotesDialog title={t('update.whatsNew')} notes={release.notes} onDismiss={() => void dismiss()}>
      {failed && <p role="alert" className="mr-auto text-sm text-danger-text">{t('update.dismissFailed')}</p>}
      <Button variant="primary" disabled={saving} onClick={() => void dismiss()}>{t('update.gotIt')}</Button>
    </ReleaseNotesDialog>
  )
}
