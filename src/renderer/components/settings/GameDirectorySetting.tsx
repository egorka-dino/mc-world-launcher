import { useId, useState } from 'react'
import { Folder, FolderOpen } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { toast } from 'sonner'
import { invoke } from '../../bridge'
import { t } from '../../i18n/t'
import { IconButton } from '../ui/Button'
import { Input } from '../ui/Input'
import { SettingError } from './SettingError'

export function GameDirectorySetting({
  bridge,
  path,
  disabled,
  onSave,
}: {
  bridge: LauncherBridge
  path: string
  disabled: boolean
  onSave(path: string): Promise<IpcResult<unknown>>
}) {
  const id = useId()
  const [error, setError] = useState<PublicError>()
  const [pending, setPending] = useState(false)

  async function pick() {
    setPending(true)
    setError(undefined)
    try {
      const picked = await invoke(bridge.dialog.pickGameDir)
      if (!picked.ok) return setError(picked.error)
      if (!picked.value) return
      const result = await onSave(picked.value)
      if (result.ok) toast.success(t('toast.saved'))
      else setError(result.error)
    } finally {
      setPending(false)
    }
  }

  async function openFolder() {
    setError(undefined)
    const result = await invoke(bridge.shell.openGameDir)
    if (!result.ok) setError(result.error)
  }

  return (
    <section className="settings-field settings-grid">
      <h2 className="text-lg font-semibold">
        <label htmlFor={id}>{t('settings.gameDir')}</label>
      </h2>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          aria-describedby={`${id}-hint`}
          className="font-mono text-[13px] font-medium"
          value={path}
          title={path}
          disabled={disabled}
          readOnly
        />
        <IconButton label={t('settings.change')} disabled={disabled || pending} onClick={() => void pick()}>
          <FolderOpen size={18} aria-hidden />
        </IconButton>
        <IconButton label={t('settings.openFolder')} disabled={disabled} onClick={() => void openFolder()}>
          <Folder size={18} aria-hidden />
        </IconButton>
      </div>
      <p id={`${id}-hint`} className="text-[13px] text-text-soft">
        {t('settings.gameDirHint')}
      </p>
      <SettingError error={error} />
    </section>
  )
}
