import { useCallback, useEffect, useState } from 'react'
import { Toaster } from 'sonner'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import type { GameState } from '@shared/lifecycle'
import { launcherBridge, preview } from './bridge'
import { Hero } from './components/Hero'
import { LogDrawer } from './components/LogDrawer'
import type { LogSource } from './components/LogDrawer'
import { NicknameDialog } from './components/NicknameDialog'
import { TopBar } from './components/TopBar'
import { useAppInfo, useGameState, useServers, useSession, useSettings, useUpdateState, useVersions } from './hooks/useLauncher'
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
  const [screen, setScreen] = useState<'play' | 'settings'>('play')
  const goBack = useCallback(() => setScreen('play'), [])
  const openSettings = useCallback(() => setScreen('settings'), [])
  const { settings, settingsError, updateSettings } = useSettings(bridge)
  const { game, gameError, lastInstall } = useGameState(bridge)
  const { session, saveNickname } = useSession(bridge)
  const { appInfo, appError } = useAppInfo(bridge)
  const mac = (appInfo?.platform ?? (preview ? 'darwin' : undefined)) === 'darwin'
  const update = useUpdateState(bridge)
  const { servers, refreshServers } = useServers(bridge)
  const waking = servers?.join?.kind === 'waking'
  // The X on the ready banner hides it until the next start (the update still installs on quit).
  const [updateDismissed, setUpdateDismissed] = useState(false)
  const { versions, versionsError } = useVersions(bridge, settings?.showUnverified ?? false, versionRevision)

  const [nickname, setNickname] = useState<{ draft: string; play: boolean; serverId?: string | undefined }>()
  const [playFailure, setPlayFailure] = useState<{ game: GameState | undefined; error: PublicError }>()
  const playState =
    playFailure && playFailure.game === game && game?.kind !== 'error'
      ? ({ kind: 'error', retry: 'play', error: playFailure.error } as const)
      : game
  const [logs, setLogs] = useState<LogSource>()
  const defaultLog = game?.kind === 'running' ? 'game' : 'launcher'
  const toggleLogs = useCallback(() => setLogs((current) => (current ? undefined : defaultLog)), [defaultLog])

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (event.defaultPrevented || !(mac ? event.metaKey : event.ctrlKey) || nickname) return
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
  }, [logs, mac, nickname, openSettings, toggleLogs, waking])

  return (
    <>
      <TopBar
        screen={screen}
        onBack={goBack}
        onSettings={openSettings}
        settingsDisabled={waking}
        onLogs={toggleLogs}
        preview={preview}
        mac={mac}
      />
      {screen === 'play' ? (
        <PlayScreen
          bridge={bridge}
          game={playState}
          gameError={gameError}
          lastInstall={lastInstall}
          settings={settings}
          session={session}
          versions={versions}
          versionsError={versionsError}
          saveNickname={saveNickname}
          updateSettings={updateSettings}
          refreshVersions={refreshVersions}
          onSettings={openSettings}
          onNeedNickname={(draft, serverId) => setNickname({ draft, play: true, serverId })}
          servers={servers}
          refreshServers={() => void refreshServers()}
          onOpenLogs={() => setLogs('launcher')}
          update={update}
          updateDismissed={updateDismissed}
          onDismissUpdate={() => setUpdateDismissed(true)}
        />
      ) : (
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
          onBack={goBack}
          onEditNickname={() => setNickname({ draft: session?.nickname ?? '', play: false })}
        />
      )}
      {nickname && (
        <NicknameDialog
          initialName={nickname.draft}
          play={nickname.play}
          serverId={nickname.serverId}
          bridge={bridge}
          saveNickname={saveNickname}
          onDismiss={() => setNickname(undefined)}
          onPlayFailure={(error) => setPlayFailure({ game, error })}
        />
      )}
      {logs && <LogDrawer bridge={bridge} initialSource={logs} onDismiss={() => setLogs(undefined)} />}
      <Toaster
        containerAriaLabel={t('toast.notifications')}
        theme="dark"
        position="bottom-center"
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
