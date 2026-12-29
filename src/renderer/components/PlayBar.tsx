import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Download, LoaderCircle, Play, RotateCw, Square, X } from 'lucide-react'
import type { GameState, InstallStatus } from '@shared/lifecycle'
import { skinsSupported } from '@shared/skins'
import type { VersionItem } from '@shared/versions'
import { errorCopy, t } from '../i18n/t'
import { InstallProgress, installAnnouncement } from './InstallProgress'
import { Progress } from './Progress'
import { Status } from './Status'
import { VersionSelect, installLabels } from './VersionSelect'
import { Button } from './ui/Button'

const play = { label: 'action.play', icon: Play, variant: 'primary' } as const
const retry = { label: 'action.retry', icon: RotateCw, variant: 'primary' } as const
const stop = { label: 'action.stop', icon: Square, variant: 'danger' } as const

function actionFor(game: GameState | undefined, install: InstallStatus) {
  switch (game?.kind) {
    case undefined:
      return { ...play, disabled: true }
    case 'checking':
      return { ...play, icon: LoaderCircle, disabled: true }
    case 'launching':
      return { ...play, label: 'action.launching', icon: LoaderCircle, disabled: true } as const
    case 'running':
      return stop
    case 'stopping':
      return { ...stop, disabled: true }
    case 'installing':
      return { label: 'action.cancel', icon: X, variant: 'default' } as const
    case 'error':
      if (!game.retry) return { ...play, disabled: true }
      if (game.retry !== 'play' || errorCopy(game.error).action === t('action.retry')) return retry
      return play
    case 'idle':
      if (install === 'missing') return { ...play, label: 'action.installPlay', icon: Download } as const
      if (install === 'partial') return { ...play, label: 'action.repairPlay', icon: Download } as const
      return play
  }
}

function announce(game: GameState | undefined, install: InstallStatus) {
  switch (game?.kind) {
    case 'checking':
      return t('version.checking')
    case 'launching':
      return t('state.launching')
    case 'running':
      return t('state.running')
    case 'stopping':
      return t('state.stopping')
    case 'installing':
      return installAnnouncement(game)
    case 'idle':
      return t(installLabels[install])
    default:
      return ''
  }
}

function RunningTime({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const minutes = Math.max(0, Math.floor((now - startedAt) / 60_000))
  return <span className="shrink-0 text-[13px] text-text-soft"> · {t('state.runningFor', { minutes })}</span>
}

interface PlayBarProps {
  game: GameState | undefined
  install: InstallStatus
  items: VersionItem[]
  selected: string
  profile: ReactNode
  utilities?: ReactNode
  /** The mods the selected version starts without. */
  skipped?: ReactNode
  noVersions: boolean
  waking: boolean
  pending: boolean
  accountBlocked?: boolean
  /** Shown on the disabled Play button: why the active account cannot play yet. */
  blockedReason?: string | undefined
  onVersion(value: string): void
  onPrimary(): void
}

export function PlayBar({
  game,
  install,
  items,
  selected,
  profile,
  utilities,
  skipped,
  noVersions,
  waking,
  pending,
  accountBlocked = false,
  blockedReason,
  onVersion,
  onPrimary,
}: PlayBarProps) {
  const kind = game?.kind
  const editable = kind === 'idle' || kind === 'error'
  const action = actionFor(game, install)
  const { icon: Icon } = action
  const noManifest = game?.kind === 'error' && game.error.code === 'MANIFEST_UNAVAILABLE'
  const activity =
    game?.kind === 'installing' ? (
      <InstallProgress progress={game} />
    ) : game?.kind === 'launching' ? (
      <>
        <Status tone="busy">{t('state.launching')}</Status>
        <Progress label={t('state.launching')} percent={game.progress === undefined ? undefined : game.progress * 100} />
      </>
    ) : waking ? (
      <Status tone="busy">{t('servers.waking')}</Status>
    ) : game?.kind === 'running' ? (
      <>
        <Status tone="ok">{t('state.running')}</Status>
        <RunningTime startedAt={game.startedAt} />
      </>
    ) : kind === 'stopping' ? (
      <Status tone="busy">{t('state.stopping')}</Status>
    ) : undefined

  const actionLabel = t(action.label)
  const blockedByAccount = action.variant === 'primary' && editable && !noManifest && accountBlocked
  const visibleAction =
    action.label === 'action.installPlay' || action.label === 'action.repairPlay'
      ? t('action.play')
      : action.label === 'action.stop'
        ? t('action.stopShort')
        : actionLabel

  return (
    <footer
      className={kind === 'installing' ? 'play-bar play-bar-installing' : 'play-bar'}
      aria-busy={kind === 'checking'}
    >
      {profile}
      <div className="launch-controls">
        {activity ? (
          <div className="launch-activity">{activity}</div>
        ) : (
          <VersionSelect
            items={items}
            selected={selected}
            install={install}
            disabled={!editable || pending || noManifest}
            checking={kind === 'checking'}
            error={noManifest && game?.kind === 'error' ? errorCopy(game.error).title : undefined}
            onChange={onVersion}
          />
        )}
        {!activity && skipped}
        <Button
          size="play"
          variant={action.variant}
          disabled={
            pending ||
            ('disabled' in action && action.disabled) ||
            blockedByAccount ||
            (action.variant === 'primary' && editable && !noManifest && noVersions)
          }
          onClick={onPrimary}
          aria-label={actionLabel}
          title={
            blockedByAccount && blockedReason ? `${actionLabel}. ${blockedReason}` : actionLabel
          }
        >
          <Icon
            size={18}
            strokeWidth={1.8}
            aria-hidden
            className={Icon === LoaderCircle ? 'animate-spin' : undefined}
          />
          {visibleAction}
        </Button>
        {kind === 'idle' && items.length > 0 && !skinsSupported(selected) && (
          <span className="version-skin-note">{t('skins.unsupported')}</span>
        )}
      </div>
      <div className="bottom-tools">{utilities}</div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announce(game, install)}
      </p>
    </footer>
  )
}
