import { useCallback, useEffect, useRef, useState } from 'react'
import { Toaster } from 'sonner'
import type { PublicError } from '@shared/errors'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type { JoinLink } from '@shared/joinLinks'
import type { GameState } from '@shared/lifecycle'
import type { SeedWorldLink } from '@shared/seedWorld'
import { invoke, launcherBridge, preview } from './bridge'
import { Hero } from './components/Hero'
import { LogScreen } from './screens/LogScreen'
import type { LogSource } from './screens/LogScreen'
import type { Destination } from './components/Navigation'
import { NicknameDialog } from './components/NicknameDialog'
import { SeedWorldDialog } from './components/SeedWorldDialog'
import { TopBar } from './components/TopBar'
import { WhatsNew } from './components/WhatsNew'
import {
  useAppInfo,
  useExternalServers,
  useFriends,
  useGameState,
  useServers,
  useSession,
  useSettings,
  useUpdateState,
  useVersions,
  useWhatsNew,
} from './hooks/useLauncher'
import { useNewYear } from './hooks/useNewYear'
import { t } from './i18n/t'
import PlayScreen from './screens/PlayScreen'
import SettingsScreen from './screens/SettingsScreen'
import './styles/tokens.css'

function Launcher({
  bridge,
  versionRevision,
  refreshVersions,
}: {
  bridge: LauncherBridge
  versionRevision: number
  refreshVersions(): void
}) {
  const newYear = useNewYear(bridge.on.resume)
  const [screen, setScreen] = useState<Destination>('home')
  const goBack = useCallback(() => {
    setScreen('home')
    requestAnimationFrame(() => document.getElementById('nav-home')?.focus())
  }, [])
  const { settings, settingsError, updateSettings } = useSettings(bridge)
  const { game, gameError, lastInstall } = useGameState(bridge)
  const { session, saveNickname } = useSession(bridge)
  const { appInfo, appError } = useAppInfo(bridge)
  const mac = (appInfo?.platform ?? (preview ? 'darwin' : undefined)) === 'darwin'
  const update = useUpdateState(bridge)
  const { value: whatsNew, setValue: setWhatsNew } = useWhatsNew(bridge)
  const { servers, refreshServers } = useServers(bridge)
  const { friends } = useFriends(bridge)
  const external = useExternalServers(bridge)
  const waking = servers?.join?.kind === 'waking'
  // The X on the ready banner hides it until the next start.
  const [updateDismissed, setUpdateDismissed] = useState(false)
  const { versions, versionsError } = useVersions(bridge, settings?.showUnverified ?? false, versionRevision)
  // Every installable release: a server on any of them is played on its own version.
  const { versions: releases } = useVersions(bridge, true, versionRevision)

  const [nickname, setNickname] = useState<{ draft: string; play: boolean; start?: (() => Promise<IpcResult<unknown>>) | undefined }>()
  const [joinLink, setJoinLink] = useState<{ link: JoinLink | null }>()
  const [seedLink, setSeedLink] = useState<{ link: SeedWorldLink; revision: number }>()
  const seedLinkRevision = useRef(0)
  const [playFailure, setPlayFailure] = useState<{ game: GameState | undefined; error: PublicError }>()
  const playState =
    playFailure && playFailure.game === game && game?.kind !== 'error'
      ? ({ kind: 'error', retry: 'play', error: playFailure.error } as const)
      : game
  const [logs, setLogs] = useState<LogSource>()
  const logOpener = useRef<HTMLElement | null>(null)
  const logButton = useRef<HTMLButtonElement>(null)
  const defaultLog = game?.kind === 'running' ? 'game' : 'launcher'
  const openLogs = useCallback((source: LogSource) => {
    logOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setLogs(source)
  }, [])
  const closeLogs = useCallback(() => {
    setLogs(undefined)
    const opener = logOpener.current
    if (opener?.isConnected && opener !== document.body) opener.focus()
    else logButton.current?.focus()
  }, [])
  const toggleLogs = useCallback(() => {
    if (logs) closeLogs()
    else openLogs(defaultLog)
  }, [closeLogs, defaultLog, logs, openLogs])
  const navigate = useCallback((next: Destination) => {
    setLogs(undefined)
    setScreen(next)
  }, [])
  const openSettings = useCallback(() => {
    navigate('settings')
    requestAnimationFrame(() => document.getElementById('nav-settings')?.focus())
  }, [navigate])
  function editNickname() {
    setNickname({ draft: session?.nickname ?? '', play: false })
  }

  useEffect(() => {
    let active = true
    async function readLink() {
      const result = await invoke(bridge.world.takeLink)
      if (active && result.ok && result.value) {
        setNickname(undefined)
        setSeedLink({ link: result.value, revision: ++seedLinkRevision.current })
      }
    }
    const unsubscribe = bridge.on.worldLink(() => void readLink())
    // Let StrictMode replay the effect before consuming the cold-start link.
    const initial = setTimeout(() => void readLink(), 0)
    return () => {
      active = false
      clearTimeout(initial)
      unsubscribe()
    }
  }, [bridge])

  // A link to a server: the servers panel shows how the game on it is getting ready.
  useEffect(() => {
    let active = true
    async function readLink() {
      const result = await invoke(bridge.join.takeLink)
      if (!active || !result.ok || !result.value) return
      setNickname(undefined)
      setJoinLink(result.value)
      navigate('home')
    }
    const unsubscribe = bridge.on.joinLink(() => void readLink())
    // Let StrictMode replay the effect before consuming the cold-start link.
    const initial = setTimeout(() => void readLink(), 0)
    return () => {
      active = false
      clearTimeout(initial)
      unsubscribe()
    }
  }, [bridge, navigate])

  // A friends link (`mcworld-launcher://friends/...`) opens its screen.
  useEffect(() => bridge.on.friendsOpen(() => navigate('friends')), [bridge, navigate])

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (event.defaultPrevented || nickname || document.querySelector('dialog[open]')) return
      if (event.key === 'Escape' && logs) {
        event.preventDefault()
        closeLogs()
        return
      }
      if (!(mac ? event.metaKey : event.ctrlKey)) return
      if (event.key.toLowerCase() === 'l') {
        event.preventDefault()
        toggleLogs()
      } else if (event.key === ',' && !logs && !waking) {
        event.preventDefault()
        openSettings()
      }
    }
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  }, [closeLogs, logs, mac, nickname, openSettings, toggleLogs, waking])

  return (
    <>
      <TopBar preview={preview} mac={mac} newYear={newYear} />
      <PlayScreen
        newYear={newYear}
        bridge={bridge}
        game={playState}
        gameError={gameError}
        lastInstall={lastInstall}
        settings={settings}
        session={session}
        versions={versions}
        releases={releases}
        versionsError={versionsError}
        updateSettings={updateSettings}
        refreshVersions={refreshVersions}
        onSettings={openSettings}
        mac={mac}
        onNeedNickname={(draft, start) => setNickname({ draft, play: true, start })}
        servers={servers}
        friends={friends}
        external={external}
        joinLink={joinLink}
        onJoinTaken={() => setJoinLink(undefined)}
        refreshServers={() => void refreshServers()}
        onOpenLogs={() => openLogs('launcher')}
        update={update}
        updateDismissed={updateDismissed}
        onDismissUpdate={() => setUpdateDismissed(true)}
        destination={screen}
        onNavigate={navigate}
        onEditNickname={editNickname}
        onToggleLogs={toggleLogs}
        logsButton={logButton}
        logScreen={logs ? <LogScreen bridge={bridge} initialSource={logs} onDismiss={closeLogs} /> : null}
        settingsScreen={
          <SettingsScreen
            bridge={bridge}
            game={game}
            settings={settings}
            settingsError={settingsError}
            session={session}
            appInfo={appInfo}
            appError={appError}
            update={update}
            updateSettings={updateSettings}
            waking={waking}
            onBack={goBack}
            onEditNickname={editNickname}
            onOpenLogs={() => openLogs('launcher')}
          />
        }
      />
      {whatsNew && !nickname && !seedLink && (
        <WhatsNew release={whatsNew} update={bridge.update} onDismiss={() => setWhatsNew(null)} />
      )}
      {nickname && (
        <NicknameDialog
          initialName={nickname.draft}
          play={nickname.play}
          start={nickname.start}
          bridge={bridge}
          saveNickname={saveNickname}
          onDismiss={() => setNickname(undefined)}
          onPlayFailure={(error) => setPlayFailure({ game, error })}
        />
      )}
      {seedLink && (
        <SeedWorldDialog
          key={seedLink.revision}
          link={seedLink.link}
          bridge={bridge}
          game={game}
          waking={waking}
          onDismiss={() => setSeedLink(undefined)}
        />
      )}
      <Toaster
        containerAriaLabel={t('toast.notifications')}
        theme="dark"
        position="bottom-center"
        offset={{ bottom: 82 }}
        duration={4000}
        toastOptions={{
          style: {
            background: 'var(--color-panel-2)',
            color: 'var(--color-text)',
            borderColor: 'var(--color-border)',
          },
        }}
      />
    </>
  )
}

export function App() {
  const [bridge, setBridge] = useState(() => (preview ? undefined : launcherBridge()))
  const [revision, setRevision] = useState(0)
  const refreshVersions = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    if (!(import.meta.env.DEV && import.meta.env.MODE === 'ui')) return
    let active = true
    let dispose: (() => void) | undefined
    void import('./dev/fakeBridge').then(({ startPreview }) => {
      if (!active) return
      const fake = startPreview(refreshVersions)
      setBridge(fake.bridge)
      dispose = fake.dispose
    })
    return () => {
      active = false
      dispose?.()
    }
  }, [refreshVersions])

  if (!bridge?.game)
    return (
      <main className="flex min-h-0 flex-1">
        <Hero />
      </main>
    )
  return <Launcher bridge={bridge} versionRevision={revision} refreshVersions={refreshVersions} />
}
