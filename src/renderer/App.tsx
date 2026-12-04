import { useCallback, useEffect, useState } from 'react'
import type { ComponentType } from 'react'
import { Toaster } from 'sonner'
import type { AppInfo, LauncherBridge } from '@shared/ipc'
import type { ErrorCode } from '@shared/errors'
import type { GameState, InstallStatus } from '@shared/lifecycle'
import type { SessionSummary } from '@shared/session'
import type { Settings } from '@shared/settings'
import type { VersionList } from '@shared/versions'
import { launcherBridge, preview } from './bridge'
import { TopBar } from './components/TopBar'
import art from './assets/hero.svg'
import { useAppInfo, useGameState, useSession, useSettings, useVersions } from './hooks/useLauncher'
import { t } from './i18n/t'
import './styles/tokens.css'

interface ScreenProps {
  bridge: LauncherBridge
  settings: Settings | undefined
  session: SessionSummary | undefined
  game: GameState | undefined
  lastInstall: InstallStatus
  versions: VersionList | undefined
  versionsError: ErrorCode | undefined
  appInfo: AppInfo | undefined
  settingsError: ErrorCode | undefined
  appError: ErrorCode | undefined
  gameError: ErrorCode | undefined
  updateSettings: ReturnType<typeof useSettings>['updateSettings']
  saveNickname: ReturnType<typeof useSession>['saveNickname']
  refreshVersions(): void
  onBack(): void
  onSettings(): void
  onNeedNickname(draft: string): void
  onEditNickname(): void
  onOpenLogs(): void
}

const screens = import.meta.glob<ComponentType<ScreenProps>>('./screens/*Screen.tsx', {
  eager: true,
  import: 'default',
})
const noop = () => undefined

function HeroPlaceholder() {
  return (
    <main className="hero">
      <img alt="" src={art} />
      <div className="hero-title">
        <h1>
          {t('hero.title').split(' Minecraft!')[0]}
          <br />
          <span className="text-accent">Minecraft!</span>
        </h1>
        <p>{t('hero.subtitle')}</p>
      </div>
    </main>
  )
}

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
  const { versions, versionsError } = useVersions(bridge, settings?.showUnverified ?? false, versionRevision)

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (event.defaultPrevented) return
      if (event.metaKey && event.key === ',') {
        event.preventDefault()
        openSettings()
      }
    }
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  }, [openSettings])

  const Screen = screens[screen === 'play' ? './screens/PlayScreen.tsx' : './screens/SettingsScreen.tsx']
  return (
    <>
      <TopBar screen={screen} onBack={goBack} onSettings={openSettings} onLogs={noop} preview={preview} />
      {Screen ? (
        <Screen
          bridge={bridge}
          game={game}
          gameError={gameError}
          lastInstall={lastInstall}
          settings={settings}
          settingsError={settingsError}
          session={session}
          appInfo={appInfo}
          appError={appError}
          versions={versions}
          versionsError={versionsError}
          saveNickname={saveNickname}
          updateSettings={updateSettings}
          refreshVersions={refreshVersions}
          onBack={goBack}
          onSettings={openSettings}
          onNeedNickname={noop}
          onEditNickname={noop}
          onOpenLogs={noop}
        />
      ) : screen === 'play' ? (
        <HeroPlaceholder />
      ) : (
        <main />
      )}
      <Toaster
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

  if (!bridge?.game) return <HeroPlaceholder />
  return <Launcher bridge={bridge} versionRevision={revision} refreshVersions={refreshVersions} />
}
