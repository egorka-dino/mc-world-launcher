import { useEffect, useState } from 'react'
import { CircleCheck, ClipboardCopy, Folder, LoaderCircle, Pencil, RotateCw, SquareTerminal } from 'lucide-react'
import { publicError } from '@shared/errors'
import type { ErrorCode, PublicError } from '@shared/errors'
import type { AppInfo, IpcResult, LauncherBridge } from '@shared/ipc'
import { BUSY_KINDS } from '@shared/lifecycle'
import type { GameState } from '@shared/lifecycle'
import type { SessionSummary } from '@shared/session'
import type { UpdateState } from '@shared/update'
import type { Settings, SettingsPatch } from '@shared/settings'
import { invoke } from '../bridge'
import { copyDiagnostics } from '../components/ErrorBanner'
import { GameDirectorySetting } from '../components/settings/GameDirectorySetting'
import { JavaSetting } from '../components/settings/JavaSetting'
import { MemorySetting } from '../components/settings/MemorySetting'
import { ResourcePackSetting } from '../components/settings/ResourcePackSetting'
import { SettingError } from '../components/settings/SettingError'
import { StatusIcon } from '../components/Status'
import { UpdateAction } from '../components/UpdateAction'
import { IconButton } from '../components/ui/Button'
import { t } from '../i18n/t'

interface SettingsScreenProps {
  bridge: LauncherBridge
  settings: Settings | undefined
  settingsError: ErrorCode | undefined
  appInfo: AppInfo | undefined
  appError: ErrorCode | undefined
  game: GameState | undefined
  session: SessionSummary | undefined
  /** Launcher update state; undefined until the first answer. */
  update?: UpdateState | undefined
  updateSettings(patch: SettingsPatch): Promise<IpcResult<Settings>>
  onBack(): void
  onEditNickname(): void
  onOpenLogs?(): void
  waking?: boolean
  /** Experimental friends servers are on: show the switch that turns them off again. */
  friendsEnabled?: boolean
}

function updateStatus(update: UpdateState | undefined): string {
  switch (update?.kind) {
    case 'checking':
      return t('update.checking')
    case 'downloading':
      return t('update.downloading', { percent: update.percent })
    case 'ready':
      return t('update.readyShort', { version: update.version })
    case 'manual':
      return t('update.manualTitle', { version: update.version })
    case 'error':
      return t('update.error')
    default:
      return t('update.upToDate')
  }
}

function SettingsSwitch({ label, title, checked, disabled, onChange }: {
  label: string
  title?: string
  checked: boolean
  disabled: boolean
  onChange(checked: boolean): Promise<void>
}) {
  const [saving, setSaving] = useState(false)
  return (
    <label className="flex min-h-11 items-center gap-3" title={title}>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled || saving}
        className="peer sr-only"
        onChange={async (event) => {
          setSaving(true)
          try {
            await onChange(event.target.checked)
          } finally {
            setSaving(false)
          }
        }}
      />
      <span
        aria-hidden
        className="relative h-6 w-10 shrink-0 rounded-full bg-panel-3 outline-offset-2 transition-colors peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-accent-3 peer-checked:[&>i]:translate-x-4 peer-disabled:opacity-50"
      >
        <i className="absolute top-1 left-1 size-4 rounded-full bg-text transition-transform" />
      </span>
      {label}
    </label>
  )
}

export default function SettingsScreen({
  bridge,
  settings,
  settingsError,
  appInfo,
  appError,
  game,
  session,
  update,
  updateSettings,
  onBack,
  onEditNickname,
  onOpenLogs,
  waking = false,
  friendsEnabled = false,
}: SettingsScreenProps) {
  const locked = waking || !game || BUSY_KINDS.includes(game.kind)
  const [settingsIssue, setSettingsIssue] = useState<PublicError>()
  const [diagnosticsIssue, setDiagnosticsIssue] = useState<PublicError>()
  const [copyFailed, setCopyFailed] = useState(false)

  useEffect(() => {
    function back(event: KeyboardEvent) {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return
      if (
        event.key === 'Escape' ||
        ((appInfo?.platform === 'darwin' ? event.metaKey : event.ctrlKey) && event.key === '[')
      ) {
        event.preventDefault()
        onBack()
      }
    }
    window.addEventListener('keydown', back)
    return () => window.removeEventListener('keydown', back)
  }, [appInfo?.platform, onBack])

  if (!settings || !appInfo) {
    const error = settingsError ?? appError
    return (
      <div className="workspace-page settings-page">
        <h1>{t('settings.title')}</h1>
        {error ? <SettingError error={publicError(error)} /> : <p role="status">{t('app.load')}</p>}
      </div>
    )
  }

  async function saveSetting(patch: SettingsPatch) {
    setSettingsIssue(undefined)
    const result = await updateSettings(patch)
    if (!result.ok) setSettingsIssue(result.error)
    return result.ok
  }

  const packAccount = session?.accounts?.find(({ id }) => id === session.activeAccountId)
  const packAccountKey = packAccount && (!packAccount.needsLogin || packAccount.offlineFallback) ? packAccount.id : null

  return (
    <div className="workspace-page settings-page">
      <h1>{t('settings.title')}</h1>
      <section className="workspace-panel">
        {locked && (
          <p role="status" className="pt-4 text-sm text-accent-2">
            {t('settings.busyLock')}
          </p>
        )}
        <MemorySetting
          memory={settings.memoryMb}
          total={appInfo.totalMemoryMb}
          disabled={locked}
          onSave={(memoryMb) => saveSetting({ memoryMb })}
        />
        <JavaSetting
          bridge={bridge}
          preference={settings.java}
          info={appInfo}
          selectedVersion={settings.selectedVersion}
          disabled={locked}
          onSave={(java) => updateSettings({ java })}
        />
        <GameDirectorySetting
          bridge={bridge}
          path={settings.gameDir}
          disabled={locked}
          onSave={(gameDir) => updateSettings({ gameDir })}
        />
        <ResourcePackSetting
          key={`pack:${packAccountKey ?? ''}`}
          signedIn={packAccountKey !== null}
          list={bridge.settings.resourcePacks}
          selection={settings.resourcePack}
          onSave={(resourcePack) => saveSetting({ resourcePack })}
        />
        <section className="settings-field">
          <SettingsSwitch
            label={t('settings.unverified')}
            title={t('settings.unverifiedHint')}
            checked={settings.showUnverified}
            disabled={false}
            onChange={async (showUnverified) => { await saveSetting({ showUnverified }) }}
          />
          {friendsEnabled && (
            <SettingsSwitch
              label={t('friends.experimental')}
              checked
              disabled={false}
              onChange={async (enabled) => { await invoke(() => bridge.friends.setEnabled(enabled)) }}
            />
          )}
          <SettingError error={settingsIssue} />
        </section>
      </section>
      <section className="workspace-panel">
        <h2 className="mb-2 text-lg font-semibold">{t('settings.diagnostics')}</h2>
        <div className="flex flex-wrap items-center gap-1">
          {onOpenLogs && (
            <IconButton label={t('logs.title')} onClick={onOpenLogs}>
              <SquareTerminal size={18} strokeWidth={1.8} aria-hidden />
            </IconButton>
          )}
          <IconButton
            label={t('settings.openLogs')}
            onClick={async () => {
              setDiagnosticsIssue(undefined)
              const result = await invoke(bridge.shell.openLogsDir)
              if (!result.ok) setDiagnosticsIssue(result.error)
            }}
          >
            <Folder size={18} strokeWidth={1.8} aria-hidden />
          </IconButton>
          <IconButton
            label={t('diag.copy')}
            onClick={async () => {
              setDiagnosticsIssue(undefined)
              const result = await copyDiagnostics(bridge)
              setCopyFailed(result === null)
              if (result && !result.ok) setDiagnosticsIssue(result.error)
            }}
          >
            <ClipboardCopy size={18} strokeWidth={1.8} aria-hidden />
          </IconButton>
          <SettingError error={diagnosticsIssue} />
          {copyFailed && (
            <p role="alert" className="text-sm text-danger-text">
              {t('diag.failed')}
            </p>
          )}
        </div>
      </section>
      <dl className="workspace-panel grid grid-cols-[5.5rem_1fr] items-center gap-y-2">
        <dt className="font-semibold">{t('settings.nickname')}</dt>
        <dd className="flex flex-wrap items-center gap-3">
          <span>{session?.nickname ?? t('common.empty')}</span>
          {!session?.activeAccountId && (
            <IconButton label={t('error.editNickname')} onClick={onEditNickname}>
              <Pencil size={17} strokeWidth={1.8} aria-hidden />
            </IconButton>
          )}
        </dd>
        <dt className="font-semibold">{t('settings.launcher')}</dt>
        <dd className="flex flex-wrap items-center gap-x-3 gap-y-1 text-text-soft">
          <span>
            {t('app.title')} {appInfo.version}
          </span>
          <span role="status" className={update?.kind === 'error' ? 'text-danger-text' : undefined}>
            {update?.kind === 'checking' ? (
              <StatusIcon icon={LoaderCircle} spin tone="busy" size={16} label={updateStatus(update)} />
            ) : update?.kind === 'idle' || update?.kind === undefined ? (
              <StatusIcon icon={CircleCheck} tone="ok" size={16} label={updateStatus(update)} />
            ) : (
              updateStatus(update)
            )}
          </span>
          {update?.kind === 'ready' || update?.kind === 'manual' ? (
            <UpdateAction
              key={update.version}
              update={update}
              onConfirm={() => {
                if (update.kind === 'ready') void invoke(bridge.update.apply)
                else window.open(update.url, '_blank', 'noopener')
              }}
            />
          ) : (
            <IconButton
              label={t('update.check')}
              disabled={update?.kind === 'checking' || update?.kind === 'downloading'}
              onClick={() => void invoke(bridge.update.check)}
            >
              <RotateCw size={17} strokeWidth={1.8} aria-hidden />
            </IconButton>
          )}
          {update?.kind === 'ready' && !update.canApplyNow && (
            <span className="basis-full text-[13px]">{t(update.notes?.length ? 'update.waitForGame' : 'update.busy')}</span>
          )}
        </dd>
      </dl>
    </div>
  )
}
