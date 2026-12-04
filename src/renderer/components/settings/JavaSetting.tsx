import { useEffect, useId, useState } from 'react'
import type { PublicError } from '@shared/errors'
import type { AppInfo, IpcResult, LauncherBridge } from '@shared/ipc'
import type { JavaProbe } from '@shared/java'
import type { JavaPreference } from '@shared/settings'
import { VERIFIED_JAVA_MAJOR } from '@shared/versions'
import { toast } from 'sonner'
import { invoke } from '../../bridge'
import { t } from '../../i18n/t'
import { Status } from '../Status'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { SettingError } from './SettingError'

function useDetectedJava(bridge: LauncherBridge, info: AppInfo, selectedVersion: string) {
  const [available, setAvailable] = useState<JavaProbe[]>([])
  useEffect(() => {
    let active = true
    void invoke(bridge.java.detect).then((result) => {
      if (active && result.ok) setAvailable(result.value)
    })
    return () => {
      active = false
    }
  }, [bridge])
  // The frozen bridge exposes probes, without a resolver or version requirements.
  const major = VERIFIED_JAVA_MAJOR[selectedVersion]
  if (major === undefined) return undefined
  return available.find((probe) => probe.arch === info.arch && probe.major === major)
}

export function JavaSetting({
  bridge,
  preference,
  info,
  selectedVersion,
  disabled,
  onSave,
}: {
  bridge: LauncherBridge
  preference: JavaPreference
  info: AppInfo
  selectedVersion: string
  disabled: boolean
  onSave(value: JavaPreference): Promise<IpcResult<unknown>>
}) {
  const id = useId()
  const detected = useDetectedJava(bridge, info, selectedVersion)
  const [custom, setCustom] = useState(false)
  const [draft, setDraft] = useState<string>()
  const [probe, setProbe] = useState<JavaProbe>()
  const [error, setError] = useState<PublicError>()
  const [pending, setPending] = useState(false)
  const customSelected = custom || preference.mode === 'custom'
  const path = draft ?? (preference.mode === 'custom' ? preference.path : '')
  // The service says where a Java came from; the path is not a reliable hint (the data folder can be anywhere).
  const resolveLabel = detected?.origin === 'managed' ? 'settings.javaManaged' : 'settings.javaSystem'

  async function save(java: JavaPreference) {
    const result = await onSave(java)
    if (result.ok) toast.success(t('toast.saved'))
    else setError(result.error)
    return result.ok
  }

  async function selectAuto() {
    setPending(true)
    setError(undefined)
    try {
      if (preference.mode === 'auto' || (await save({ mode: 'auto' }))) {
        setCustom(false)
        setProbe(undefined)
        setDraft(undefined)
      }
    } finally {
      setPending(false)
    }
  }

  async function pick() {
    setPending(true)
    try {
      const picked = await invoke(bridge.dialog.pickJava)
      if (!picked.ok) return setError(picked.error)
      if (!picked.value) return
      const next = picked.value
      setError(undefined)
      setDraft(next)
      setProbe(undefined)
      const checked = await invoke(() => bridge.java.validate(next))
      if (!checked.ok) return setError(checked.error)
      if (await save({ mode: 'custom', path: next })) setProbe(checked.value)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="border-b border-border py-5">
      <fieldset disabled={disabled || pending} className="space-y-1">
        <legend className="text-lg font-semibold">{t('settings.java')}</legend>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="radio"
            name={id}
            className="size-5 accent-accent"
            checked={!customSelected}
            onChange={() => {
              void selectAuto()
            }}
          />
          {t('settings.javaAuto')}{' '}
          <span className="text-sm text-text-soft">— {t('settings.javaAutoHint')}</span>
        </label>
        <p className="pl-7 text-[13px] text-text-soft">
          {detected ? (
            <Status tone="ok">{t(resolveLabel, { version: detected.version, arch: detected.arch })}</Status>
          ) : (
            t('settings.javaLater')
          )}
        </p>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="radio"
            name={id}
            className="size-5 accent-accent"
            checked={customSelected}
            onChange={() => {
              setCustom(true)
              setError(undefined)
            }}
          />
          {t('settings.javaCustom')}
        </label>
        <div className="flex items-center gap-2 pl-7">
          <Input
            aria-label={t('settings.javaCustom')}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${id}-error` : undefined}
            className="font-mono text-[13px] font-medium"
            value={path}
            readOnly
            disabled={!customSelected}
          />
          <Button
            className="shrink-0"
            disabled={!customSelected}
            onClick={() => {
              void pick()
            }}
          >
            {t('settings.choose')}
          </Button>
        </div>
      </fieldset>
      <div className="mt-1 pl-7">
        {error ? (
          <SettingError id={`${id}-error`} error={error} />
        ) : (
          probe && <Status tone="ok">{t('settings.javaOk', { major: probe.major, arch: probe.arch })}</Status>
        )}
      </div>
    </section>
  )
}
