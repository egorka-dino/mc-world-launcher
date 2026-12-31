import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Folder, SquareTerminal } from 'lucide-react'
import { publicError } from '@shared/errors'
import type { ErrorCode, PublicError } from '@shared/errors'
import type { JoinLink } from '@shared/joinLinks'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type { GameState, InstallStatus } from '@shared/lifecycle'
import type { LauncherServer, ServerListState } from '@shared/servers'
import type { SessionSummary } from '@shared/session'
import type { UpdateState } from '@shared/update'
import { usernameSchema } from '@shared/settings'
import type { ServersTab, Settings, SettingsPatch } from '@shared/settings'
import { DEFAULT_VERSION } from '@shared/versions'
import type { VersionList } from '@shared/versions'
import { invoke } from '../bridge'
import { AccountNotice, accountBlockReason } from '../components/AccountNotice'
import { ErrorBanner } from '../components/ErrorBanner'
import { Hero } from '../components/Hero'
import { OfflineBanner } from '../components/OfflineBanner'
import { PlayBar } from '../components/PlayBar'
import { SkippedMods, useSkippedMods } from '../components/SkippedMods'
import { MoveModsBanner, MoveModsDialog, useMoveOffer } from '../components/MoveMods'
import { PlayerPicker } from '../components/PlayerPicker'
import { ServersPanel } from '../components/ServersPanel'
import { IconButton } from '../components/ui/Button'
import { BuildsScreen } from './BuildsScreen'
import { CatalogScreen } from './CatalogScreen'
import { WardrobeScreen } from './WardrobeScreen'
import { FriendsScreen } from './FriendsScreen'
import { PlaytimeScreen } from './PlaytimeScreen'
import { ScreenshotsScreen } from './ScreenshotsScreen'
import type { FriendsState } from '@shared/friends'
import type { ExternalServersState } from '@shared/externalServers'
import { ExternalServers } from '../components/ExternalServers'
import { MissingModsBanner, UnknownModsDialog } from '../components/ServerMods'
import { LocalServers } from '../components/LocalServers'
import { Navigation } from '../components/Navigation'
import type { Destination } from '../components/Navigation'
import { UpdateBanner, updateBannerState } from '../components/UpdateBanner'
import { useFriendsPolling, useMissingMods, usePlayerNames } from '../hooks/useLauncher'
import { useAccountHead } from '../hooks/useAccountHead'
import { t } from '../i18n/t'

interface PlayScreenProps {
  newYear?: boolean
  bridge: LauncherBridge
  settings: Settings | undefined
  session: SessionSummary | undefined
  game: GameState | undefined
  gameError: ErrorCode | undefined
  lastInstall: InstallStatus
  versions: VersionList | undefined
  /** Every release the launcher can install (servers start their own version). */
  releases?: VersionList | undefined
  versionsError: ErrorCode | undefined
  updateSettings(patch: SettingsPatch): Promise<IpcResult<Settings>>
  refreshVersions(): void
  onSettings(): void
  /** Shows ⌘ shortcuts on macOS and Ctrl elsewhere. */
  mac?: boolean
  /** `start`: the nickname was asked for by a server's Play; the dialog then does that instead of the plain Play. */
  onNeedNickname(draft: string, start?: () => Promise<IpcResult<unknown>>): void
  onOpenLogs(): void
  onEditNickname?(): void
  onToggleLogs?(): void
  logsButton?: RefObject<HTMLButtonElement | null>
  logScreen?: ReactNode
  settingsScreen?: ReactNode
  destination?: Destination
  onNavigate?(destination: Destination): void
  /** MC-World servers (item #61). */
  servers?: ServerListState | undefined
  refreshServers?(): void
  /** A link to a server was opened (`link: null` — it cannot be used). Taken once, as soon as Play is possible. */
  joinLink?: { link: JoinLink | null } | undefined
  onJoinTaken?(): void
  /** Launcher update (v0.2); the banner shows only for a ready or manual update and only when nothing more urgent is shown. */
  update?: UpdateState | undefined
  updateDismissed?: boolean
  onDismissUpdate?(): void
  /** Friends servers. */
  friends?: FriendsState | undefined
  /** Third-party servers. */
  external?: ExternalServersState | undefined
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
  newYear = false,
  bridge,
  settings,
  session,
  game,
  gameError,
  lastInstall,
  versions,
  releases,
  versionsError,
  updateSettings,
  refreshVersions,
  onSettings,
  mac = false,
  onNeedNickname,
  onOpenLogs,
  onEditNickname,
  onToggleLogs,
  logsButton,
  logScreen,
  settingsScreen,
  destination = 'home',
  onNavigate,
  update,
  updateDismissed = false,
  onDismissUpdate,
  servers,
  refreshServers,
  friends,
  external,
  joinLink,
  onJoinTaken,
}: PlayScreenProps) {
  const activeAccount = session?.accounts?.find((account) => account.id === session.activeAccountId)
  const [headRevision, setHeadRevision] = useState(0)
  const accountHead = useAccountHead(activeAccount, headRevision)
  const draft = session?.nickname ?? ''
  const valid = usernameSchema.safeParse(draft).success
  const [localError, setLocalError] = useState<PublicError>()
  /** What «Повторить» does about `localError`; without it the launcher looks at the game again. */
  const [again, setAgain] = useState<JoinLink>()
  const [pending, setPending] = useState(false)
  const operation = useRef(false)
  // The saved tab, until the player opens another one.
  const [openedTab, setTab] = useState<ServersTab>()
  const tab = openedTab ?? settings?.serversTab ?? 'world'
  const [refreshing, setRefreshing] = useState(false)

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
  const blockReason = accountBlockReason(activeAccount)
  const accountBlocked = Boolean(blockReason)
  const noticeId = useId()
  const modifier = mac ? '⌘' : 'Ctrl+'
  const namesAccountId = activeAccount?.needsLogin ? undefined : activeAccount?.id
  const playerNames = usePlayerNames(bridge, servers, namesAccountId)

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

  async function perform(action: () => Promise<IpcResult<unknown>>, lock = true) {
    if (lock && operation.current) return
    if (lock) {
      operation.current = true
      setPending(true)
    }
    setLocalError(undefined)
    setAgain(undefined)
    try {
      const result = await invoke(action)
      if (!result.ok) {
        if (nicknameErrors.has(result.error.code)) onNeedNickname(draft, action === bridge.game.primary ? undefined : action)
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
    if (state?.kind === 'error' && state.retry === 'check') return refresh()
    if (state?.kind === 'error' && state.retry === 'install') return perform(bridge.game.retry)
    if (accountBlocked) return
    if (!valid) return onNeedNickname(draft)
    return perform(state?.kind === 'error' ? bridge.game.retry : bridge.game.primary)
  }

  /** Play of any server in the panel. */
  function launch(action: () => Promise<IpcResult<void>>) {
    if (accountBlocked) return
    if (!valid) return onNeedNickname(draft, action)
    void perform(action)
  }

  /** The same as Play of that server. Whether the game is busy the main process knows best: the link may be the one it is busy with. */
  async function openLink(link: JoinLink | null) {
    if (!link) return setLocalError(publicError('JOIN_LINK_INVALID'))
    // Not saved: the player has not chosen this tab.
    setTab(({ friend: 'local', world: 'world', external: 'external' } as const)[link.kind])
    const action = () => bridge.join.play(link)
    if (!valid) return onNeedNickname(draft, action)
    await perform(action, !operation.current)
    setAgain(link)
  }

  // At a cold start the link is here before the player and the game are known. A sign-in that has ended is asked for first.
  const linkReady = Boolean(settings && session && game) && !accountBlocked && !(game?.kind === 'checking' && !game.thenPlay)
  const takeLink = useEffectEvent((link: JoinLink | null) => {
    onJoinTaken?.()
    void openLink(link)
  })
  useEffect(() => {
    if (!joinLink || !linkReady) return
    const timer = setTimeout(() => takeLink(joinLink.link), 0)
    return () => clearTimeout(timer)
  }, [joinLink, linkReady])

  function openTab(next: ServersTab) {
    setTab(next)
    void updateSettings({ serversTab: next })
  }

  async function refreshTab() {
    if (tab === 'world') return refreshServers?.()
    setRefreshing(true)
    await invoke<unknown>(tab === 'local' ? bridge.friends.refresh : () => bridge.external.refresh(true))
    setRefreshing(false)
  }

  function refresh() {
    refreshVersions()
    return perform(bridge.game.refresh)
  }

  function recover() {
    if (!error) return
    if (settingsErrors.has(error.code)) onSettings()
    else if (error.code === 'MOD_FAILED') void perform(bridge.mods.turnOffBroken)
    else if (error.code === 'UPDATE_FAILED') void perform(bridge.mods.restorePrevious)
    else if (nicknameErrors.has(error.code)) onNeedNickname(draft)
    else if (error.code === 'GAME_DIR_FORBIDDEN') {
      void perform(async () => {
        const picked = await bridge.dialog.pickGameDir()
        if (!picked.ok || picked.value === null) return picked
        return updateSettings({ gameDir: picked.value })
      })
    } else if (localError && again) void openLink(again)
    else if (lifecycleError || emptyManifest) void primary()
    else void refresh()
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
      error.code === 'MOD_FAILED' ||
      error.code === 'UPDATE_FAILED' ||
      (!lifecycleError && !emptyManifest) ||
      (state?.kind === 'error' && !state.retry)),
  )

  const launchLocked = pending || waking || !(state?.kind === 'idle' || state?.kind === 'error')
  const noVersions = Boolean(versions && versions.items.length === 0)
  const showLog = Boolean(logScreen)
  const fullStage = showLog || destination === 'screenshots' || destination === 'playtime'
  const banner = updateBannerState(update)
  const missingMods = useMissingMods(bridge)
  const [moved, setMoved] = useState(0)
  const moment = JSON.stringify([game?.kind, destination, settings?.gameDir, moved])
  const skipped = useSkippedMods(bridge, selected, moment)
  const { offer, look } = useMoveOffer(bridge, selected, moment)
  /** From which version the mods are being moved; the window belongs to the version it was opened for. */
  const [moving, setMoving] = useState<{ from: string; version: string }>()
  const undecided = friends?.friends.find((friend) => friend.mods?.state === 'unknown')
  const releaseIds = releases?.items.map((item) => item.id)
  useFriendsPolling(bridge, !fullStage && (destination === 'friends' || tab === 'local'))

  return (
    <>
      <div className={fullStage ? 'launcher-workspace full-stage' : 'launcher-workspace'}>
        <Navigation
          selected={showLog ? undefined : destination}
          waking={waking}
          settingsShortcut={`${modifier},`}
          onNavigate={(next) => onNavigate?.(next)}
        />
        <main className="workspace-stage" key={showLog ? 'log' : destination}>
          {showLog ? (
            logScreen
          ) : destination === 'home' ? (
            <Hero newYear={newYear} />
          ) : destination === 'settings' ? (
            settingsScreen
          ) : destination === 'wardrobe' ? (
            <WardrobeScreen
              bridge={bridge}
              session={session}
              selected={selected}
              accountHead={accountHead}
              onSkinChanged={() => setHeadRevision((value) => value + 1)}
            />
          ) : destination === 'friends' && friends ? (
            <FriendsScreen bridge={bridge} friends={friends} gameLocked={launchLocked || accountBlocked} onNeedNickname={(start) => onNeedNickname(draft, start)} />
          ) : destination === 'screenshots' ? (
            <ScreenshotsScreen key={settings?.gameDir} gallery={bridge.screenshots} />
          ) : destination === 'playtime' ? (
            <PlaytimeScreen playtime={bridge.playtime} />
          ) : destination === 'catalog' ? (
            <CatalogScreen key={JSON.stringify([settings?.gameDir, selected])} bridge={bridge} version={selected} locked={launchLocked} moveFrom={offer?.from} moved={moved} onMove={(from) => setMoving({ from, version: selected })} onChanged={() => void look()} />
          ) : (
            <BuildsScreen
              versions={versions}
              error={versionsError}
              selected={selected}
              install={install}
              disabled={launchLocked}
              onSelect={changeVersion}
              onRefresh={() => void refresh()}
            />
          )}
        </main>
        {!fullStage && (
          <ServersPanel
            state={servers}
            playerNames={playerNames.names}
            namesEnabled={Boolean(namesAccountId)}
            onRefreshNames={playerNames.refresh}
            gameVersion={selected}
            versions={releaseIds}
            disabled={accountBlocked || launchLocked}
            onRefresh={() => void refreshTab()}
            onPlay={(server: LauncherServer) => launch(() => bridge.game.playServer(server.id))}
            onCancelWake={() => void perform(bridge.servers.cancelWake, false)}
            tab={tab}
            onTab={openTab}
            refreshing={refreshing}
          >
            {tab === 'local' ? (
              <LocalServers bridge={bridge} friends={friends} locked={accountBlocked || launchLocked} onLaunch={launch} onCreate={() => onNavigate?.('friends')} />
            ) : (
              <ExternalServers bridge={bridge} state={external} versions={releaseIds ?? []} locked={accountBlocked || launchLocked} onLaunch={launch} />
            )}
          </ServersPanel>
        )}
      </div>
      {undecided && <UnknownModsDialog bridge={bridge} friend={undecided} onPlay={(without) => launch(() => bridge.friends.play(undecided.code, without))} />}
      {moving?.version === selected && (
        <MoveModsDialog bridge={bridge.mods} version={selected} from={moving.from} locked={launchLocked} onMoved={() => setMoved((count) => count + 1)} onDismiss={() => { setMoving(undefined); void look() }} />
      )}
      {activeAccount && accountBlocked && (
        <AccountNotice
          id={noticeId}
          bridge={bridge}
          account={activeAccount}
          disabled={launchLocked}
          perform={(action) => perform(action)}
        />
      )}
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
      ) : missingMods ? (
        <MissingModsBanner bridge={bridge} missing={missingMods} />
      ) : cached ? (
        <OfflineBanner />
      ) : offer && offer.ready.length > 0 && !launchLocked ? (
        <MoveModsBanner offer={offer} version={selected} onOpen={() => setMoving({ from: offer.from, version: selected })} onHide={() => void invoke(() => bridge.mods.hideMove(selected)).then(look)} />
      ) : (
        banner &&
        !(updateDismissed && banner.kind === 'ready') && (
          <UpdateBanner
            update={banner}
            onApply={() => void invoke(bridge.update.apply)}
            onDownload={() => {
              if (banner.kind === 'manual') window.open(banner.url, '_blank', 'noopener')
            }}
            onDismiss={() => onDismissUpdate?.()}
          />
        )
      )}
      <PlayBar
        game={state}
        install={install}
        items={versions?.items ?? []}
        selected={selected}
        pending={(pending || waking) && state?.kind !== 'installing' && state?.kind !== 'running'}
        accountBlocked={accountBlocked}
        blockedReason={blockReason}
        noVersions={noVersions}
        waking={waking}
        profile={
          <PlayerPicker
            bridge={bridge}
            session={session}
            accountHead={accountHead}
            disabled={launchLocked}
            onEdit={() => onEditNickname?.()}
          />
        }
        utilities={
          <>
            <IconButton
              label={t('settings.openFolder')}
              onClick={() => void perform(bridge.shell.openGameDir, false)}
            >
              <Folder size={18} strokeWidth={1.8} aria-hidden />
            </IconButton>
            <IconButton
              ref={logsButton}
              label={t('logs.title')}
              shortcut={`${modifier}L`}
              aria-pressed={showLog}
              onClick={onToggleLogs}
            >
              <SquareTerminal size={18} strokeWidth={1.8} aria-hidden />
            </IconButton>
          </>
        }
        skipped={<SkippedMods mods={skipped.mods} version={selected} disabled={launchLocked} onTurnOn={(key) => void skipped.turnOn(key)} />}
        onVersion={changeVersion}
        onPrimary={() => void primary()}
      />
    </>
  )
}
