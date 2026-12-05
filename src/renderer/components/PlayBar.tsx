import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Download, LoaderCircle, Play, RotateCw, Square, X } from 'lucide-react'
import type { GameState, InstallStatus } from '@shared/lifecycle'
import type { WorldAccount } from '@shared/session'
import { skinsSupported } from '@shared/skins'
import type { VersionItem } from '@shared/versions'
import { errorCopy, t } from '../i18n/t'
import { AccountCard } from './AccountCard'
import { InstallProgress, installAnnouncement } from './InstallProgress'
import { Progress } from './Progress'
import { Status } from './Status'
import { InstallStatusLabel, VersionSelect, installLabels } from './VersionSelect'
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
  draft: string
  invalid: boolean
  pending: boolean
  activeAccount?: WorldAccount | undefined
  accountBlocked?: boolean
  picker?: ReactNode
  nicknameActions?: ReactNode
  onDraft(value: string): void
  onBlur(): void
  onVersion(value: string): void
  onPrimary(): void
}

export function PlayBar({
  game,
  install,
  items,
  selected,
  draft,
  invalid,
  pending,
  activeAccount,
  accountBlocked = false,
  picker,
  nicknameActions,
  onDraft,
  onBlur,
  onVersion,
  onPrimary,
}: PlayBarProps) {
  const kind = game?.kind
  const editable = kind === 'idle' || kind === 'error'
  const action = actionFor(game, install)
  const { icon: Icon } = action
  const noManifest = game?.kind === 'error' && game.error.code === 'MANIFEST_UNAVAILABLE'
  const status =
    kind === 'checking'
      ? t('version.checking')
      : kind === 'launching'
        ? t('state.launching')
        : kind === 'stopping'
          ? t('state.stopping')
          : undefined

  return (
    <div className="order-last shrink-0">
      <div
        aria-busy={kind === 'checking'}
        className="grid min-h-[120px] grid-cols-[250px_minmax(0,1fr)_240px] items-center gap-4 border-t border-border bg-panel px-[var(--window-gutter)] py-3 min-[900px]:grid-cols-[280px_minmax(0,1fr)_264px] min-[900px]:gap-6"
      >
        <AccountCard
          draft={draft}
          invalid={invalid}
          disabled={!editable}
          onChange={onDraft}
          onBlur={onBlur}
          active={activeAccount}
          picker={picker}
          nicknameActions={nicknameActions}
        />
        {game?.kind === 'installing' ? (
          <InstallProgress progress={game} />
        ) : (
          <div className="flex min-w-0 flex-col gap-1">
            {!game ? (
              <>
                <span aria-hidden className="h-[18px] w-16 rounded-sm bg-panel-2" />
                <span aria-hidden className="h-11 rounded-sm bg-panel-2" />
                <span aria-hidden className="h-[18px] w-28 rounded-sm bg-panel-2" />
              </>
            ) : kind === 'launching' ? (
              <>
                <Status tone="busy">{status}</Status>
                <Progress label={t('state.launching')} />
              </>
            ) : (
              <>
                <VersionSelect
                  items={items}
                  selected={selected}
                  install={install}
                  disabled={!editable || pending || noManifest}
                  onChange={onVersion}
                  showMeta={editable && !noManifest}
                />
                <div className="min-h-4.5">
                  {noManifest ? (
                    <Status tone="error">{errorCopy(game.error).title}</Status>
                  ) : status ? (
                    <Status tone="busy">{status}</Status>
                  ) : kind === 'running' ? (
                    <>
                      <Status tone="ok">{t('state.running')}</Status>
                      <RunningTime startedAt={game.startedAt} />
                    </>
                  ) : (
                    <span className="flex min-w-0 items-baseline">
                      <InstallStatusLabel install={install} />
                      {selected !== '' && !skinsSupported(selected) && (
                        <span className="truncate text-[13px] text-text-soft">&nbsp;· {t('skins.unsupported')}</span>
                      )}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>
        )}
        <Button
          size="play"
          variant={action.variant}
          disabled={pending || ('disabled' in action && action.disabled) ||
            (action.variant === 'primary' && editable && !noManifest && accountBlocked)}
          onClick={onPrimary}
        >
          <Icon size={20} aria-hidden className={Icon === LoaderCircle ? 'animate-spin' : undefined} />
          {t(action.label)}
        </Button>
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announce(game, install)}
      </p>
    </div>
  )
}
