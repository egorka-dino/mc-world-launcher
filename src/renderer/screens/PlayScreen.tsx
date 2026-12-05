import { useEffect, useRef, useState } from 'react'
import { publicError } from '@shared/errors'
import type { ErrorCode, PublicError } from '@shared/errors'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type { GameState, InstallStatus } from '@shared/lifecycle'
import type { LauncherServer, ServerListState } from '@shared/servers'
import type { SessionSummary } from '@shared/session'
import type { UpdateState } from '@shared/update'
import { usernameSchema } from '@shared/settings'
import type { Settings, SettingsPatch } from '@shared/settings'
import { DEFAULT_VERSION } from '@shared/versions'
import type { VersionList } from '@shared/versions'
import { invoke } from '../bridge'
import { ErrorBanner } from '../components/ErrorBanner'
import { Hero } from '../components/Hero'
import { OfflineBanner } from '../components/OfflineBanner'
import { PlayBar } from '../components/PlayBar'
import { PlayerPicker } from '../components/PlayerPicker'
import { ServersPanel } from '../components/ServersPanel'
import { Button } from '../components/ui/Button'
import { UpdateBanner, updateBannerState } from '../components/UpdateBanner'
import { usePlayerNames } from '../hooks/useLauncher'
import { t } from '../i18n/t'

interface PlayScreenProps {
  bridge: LauncherBridge
  settings: Settings | undefined
  session: SessionSummary | undefined
  game: GameState | undefined
  gameError: ErrorCode | undefined
  lastInstall: InstallStatus
  versions: VersionList | undefined
  versionsError: ErrorCode | undefined
  updateSettings(patch: SettingsPatch): Promise<IpcResult<Settings>>
  saveNickname(name: string): Promise<IpcResult<SessionSummary>>
  refreshVersions(): void
  onSettings(): void
  /** `serverId`: the nickname was asked for by "Играть на сервере"; the dialog then joins that server. */
  onNeedNickname(draft: string, serverId?: string): void
  onOpenLogs(): void
  /** MC-World servers (item #61). */
  servers?: ServerListState | undefined
  refreshServers?(): void
  /** Launcher update (v0.2); the banner shows only for a ready or manual update and only when nothing more urgent is shown. */
  update?: UpdateState | undefined
  updateDismissed?: boolean
  onDismissUpdate?(): void
}

const settingsErrors = new Set<ErrorCode>([
  'PERMISSION_DENIED',
  'JAVA_NOT_FOUND',
  'JAVA_INVALID',
  'JAVA_WRONG_VERSION',
  'JAVA_WRONG_ARCH',
])
const nicknameErrors = new Set<ErrorCode>(['NICKNAME_REQUIRED', 'NICKNAME_INVALID'])
const lastFocusRefresh = new WeakMap<LauncherBridge, number>()

export default function PlayScreen({
  bridge,
  settings,
  session,
  game,
  gameError,
  lastInstall,
  versions,
  versionsError,
  updateSettings,
  saveNickname,
  refreshVersions,
  onSettings,
  onNeedNickname,
  onOpenLogs,
  update,
  updateDismissed = false,
  onDismissUpdate,
  servers,
  refreshServers,
}: PlayScreenProps) {
  const activeAccount = session?.accounts?.find((account) => account.id === session.activeAccountId)
  const savedName = session?.nickname ?? ''
  const [edit, setEdit] = useState({ from: savedName, value: savedName, touched: false })
  const draft = !activeAccount && edit.from === savedName ? edit.value : savedName
  const valid = usernameSchema.safeParse(draft).success
  const invalid = !activeAccount && edit.from === savedName && edit.touched && !valid
  const [localError, setLocalError] = useState<PublicError>()
  const [pending, setPending] = useState(false)
  const operation = useRef(false)
  const saving = useRef<{ name: string; promise: Promise<IpcResult<SessionSummary>> } | undefined>(undefined)

  const emptyManifest = versionsError === 'MANIFEST_UNAVAILABLE'
  const lifecycleError = game?.kind === 'error' ? game.error : undefined
  const error =
    localError ??
    lifecycleError ??
    (versionsError ? publicError(versionsError) : gameError ? publicError(gameError) : undefined)
  const state =
    game?.kind === 'idle' && emptyManifest && error
      ? ({ kind: 'error', retry: 'check', error } as const)
      : game
  const selected = settings?.selectedVersion ?? DEFAULT_VERSION
  const listedInstall = versions?.items.find((item) => item.id === selected)?.install ?? 'unknown'
  const install =
    game?.kind === 'idle' ? game.install : lastInstall === 'unknown' ? listedInstall : lastInstall
  const cached = versions?.source === 'cache'
  const canCheck = game?.kind === 'idle' || lifecycleError?.code === 'MANIFEST_UNAVAILABLE'
  const waking = servers?.join?.kind === 'waking'
  const accountBlocked = Boolean(activeAccount && ((activeAccount.needsLogin && !activeAccount.offlineFallback) || activeAccount.nickname === null))
  const playerNames = usePlayerNames(bridge, servers, activeAccount?.needsLogin ? undefined : activeAccount?.id)

  useEffect(() => {
    function refreshOnFocus() {
      if (
        !(cached || emptyManifest) ||
        !canCheck ||
        Date.now() - (lastFocusRefresh.get(bridge) ?? 0) < 30_000
      )
        return
      lastFocusRefresh.set(bridge, Date.now())
      refreshVersions()
      void invoke(bridge.game.refresh)
    }
    window.addEventListener('focus', refreshOnFocus)
    return () => window.removeEventListener('focus', refreshOnFocus)
  }, [bridge, cached, canCheck, emptyManifest, refreshVersions])

  async function persistNickname() {
    if (activeAccount || draft === savedName) return { ok: true as const, value: undefined }
    if (saving.current?.name !== draft) {
      const previous = saving.current?.promise
      const promise = previous ? previous.then(() => saveNickname(draft)) : saveNickname(draft)
      saving.current = { name: draft, promise }
    }
    const task = saving.current
    const result = await task.promise
    if (saving.current === task) {
      saving.current = undefined
      if (!result.ok) setLocalError(result.error)
    }
    return result
  }

  async function perform(action: () => Promise<IpcResult<unknown>>, lock = true, serverId?: string) {
    if (lock && operation.current) return
    if (lock) {
      operation.current = true
      setPending(true)
    }
    setLocalError(undefined)
    try {
      const result = await invoke(action)
      if (!result.ok) {
        if (nicknameErrors.has(result.error.code)) onNeedNickname(draft, serverId)
        else setLocalError(result.error)
      }
    } finally {
      if (lock) {
        operation.current = false
        setPending(false)
      }
    }
  }

  function primary() {
    if (state?.kind === 'installing') return perform(bridge.game.cancel, false)
    if (state?.kind === 'running') return perform(bridge.game.stop, false)
    if (state?.kind === 'error' && state.retry === 'check') {
      refreshVersions()
      return perform(bridge.game.refresh)
    }
    if (state?.kind === 'error' && state.retry === 'install') return perform(bridge.game.retry)
    if (accountBlocked) return
    if (!valid) {
      setEdit({ from: savedName, value: draft, touched: true })
      onNeedNickname(draft)
      return
    }
    return perform(async () => {
      const saved = await persistNickname()
      if (!saved.ok) return saved
      return state?.kind === 'error' ? bridge.game.retry() : bridge.game.primary()
    })
  }

  function playServer(server: LauncherServer) {
    if (accountBlocked) return
    if (!valid) {
      setEdit({ from: savedName, value: draft, touched: true })
      onNeedNickname(draft, server.id)
      return
    }
    return perform(
      async () => {
        const saved = await persistNickname()
        if (!saved.ok) return saved
        return bridge.game.playServer(server.id)
      },
      true,
      server.id,
    )
  }

  function recover() {
    if (!error) return
    if (settingsErrors.has(error.code)) onSettings()
    else if (nicknameErrors.has(error.code)) onNeedNickname(draft)
    else if (error.code === 'GAME_DIR_FORBIDDEN') {
      void perform(async () => {
        const picked = await bridge.dialog.pickGameDir()
        if (!picked.ok || picked.value === null) return picked
        return updateSettings({ gameDir: picked.value })
      })
    } else if (lifecycleError || emptyManifest) void primary()
    else {
      refreshVersions()
      void perform(bridge.game.refresh)
    }
  }

  function changeVersion(selectedVersion: string) {
    // The controller observes settings changes and checks the new version.
    void perform(() => updateSettings({ selectedVersion }))
  }

  const showRecovery = Boolean(
    error &&
    (settingsErrors.has(error.code) ||
      nicknameErrors.has(error.code) ||
      error.code === 'GAME_DIR_FORBIDDEN' ||
      (!lifecycleError && !emptyManifest) ||
      (state?.kind === 'error' && !state.retry)),
  )

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <Hero>
        <ServersPanel
          state={servers}
          playerNames={playerNames}
          gameVersion={selected}
          versions={emptyManifest ? [] : (versions?.items.map((item) => item.id) ?? [])}
          disabled={accountBlocked || pending || !(state?.kind === 'idle' || state?.kind === 'error')}
          onRefresh={() => refreshServers?.()}
          onPlay={(server) => void playServer(server)}
          onVersion={changeVersion}
          onCancelWake={() => void perform(bridge.servers.cancelWake, false)}
        />
      </Hero>
      <PlayBar
        game={state}
        install={install}
        items={emptyManifest ? [] : (versions?.items ?? [])}
        selected={selected}
        draft={draft}
        invalid={invalid}
        activeAccount={activeAccount}
        accountBlocked={accountBlocked}
        picker={session?.accounts && (
          <PlayerPicker bridge={bridge} session={session}
            disabled={pending || waking || !(state?.kind === 'idle' || state?.kind === 'error')} />
        )}
        nicknameActions={activeAccount && !activeAccount.needsLogin && activeAccount.nickname === null && (
          <div className="flex flex-wrap gap-x-2">
            <Button variant="ghost" className="h-7! min-h-0! px-1! text-[13px]!" disabled={pending}
              onClick={() => void perform(bridge.session.openProfile)}>
              {t('accounts.chooseNickname')}
            </Button>
            <Button variant="ghost" className="h-7! min-h-0! px-1! text-[13px]!" disabled={pending}
              onClick={() => void perform(bridge.session.recheck)}>
              {t('accounts.recheck')}
            </Button>
          </div>
        )}
        pending={(pending || waking) && state?.kind !== 'installing' && state?.kind !== 'running'}
        onDraft={(value) =>
          setEdit({ from: savedName, value, touched: edit.from === savedName && edit.touched })
        }
        onBlur={() => {
          if (activeAccount) return
          setEdit({ from: savedName, value: draft, touched: true })
          if (valid) void persistNickname()
        }}
        onVersion={changeVersion}
        onPrimary={() => {
          void primary()
        }}
      />
      {error ? (
        <ErrorBanner
          key={error.code}
          bridge={bridge}
          error={error}
          showRecovery={showRecovery}
          onRecover={recover}
          onDetails={onOpenLogs}
          onDismiss={
            // The missing-version-list banner stays until the list is back: dismissing it would only hide the reason Play is unavailable.
            localError || lifecycleError || gameError
              ? () => {
                  void perform(bridge.game.refresh)
                }
              : undefined
          }
        />
      ) : cached ? (
        <OfflineBanner />
      ) : (
        (() => {
          const banner = updateBannerState(update)
          if (!banner || (updateDismissed && banner.kind === 'ready')) return null
          return (
            <UpdateBanner
              update={banner}
              onApply={() => void invoke(bridge.update.apply)}
              onDownload={() => {
                if (banner.kind === 'manual') window.open(banner.url, '_blank', 'noopener')
              }}
              onDismiss={() => onDismissUpdate?.()}
            />
          )
        })()
      )}
    </main>
  )
}
