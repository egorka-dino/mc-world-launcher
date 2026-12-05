import { useEffect, useId, useState } from 'react'
import { Play, RotateCw } from 'lucide-react'
import { minecraftVersionOf } from '@shared/servers'
import type { LauncherServer, ServerJoinState, ServerListState, ServerStatus } from '@shared/servers'
import { t } from '../i18n/t'
import { PlayerHead } from './PlayerHead'
import { Status } from './Status'
import { Button, IconButton } from './ui/Button'

const statusCopy = {
  online: { tone: 'ok', key: 'servers.online' },
  starting: { tone: 'busy', key: 'servers.starting' },
  offline: { tone: 'idle', key: 'servers.offline' },
  stopping: { tone: 'idle', key: 'servers.stopping' },
  unknown: { tone: 'idle', key: 'servers.unknown' },
} as const satisfies Record<ServerStatus, { tone: 'ok' | 'busy' | 'idle'; key: string }>

export interface ServersPanelProps {
  state: ServerListState | undefined
  playerNames?: Record<string, string[]> | undefined
  /** The version the launcher will start (the version select). */
  gameVersion: string
  /** Versions the player can switch to from a version warning. */
  versions: readonly string[]
  /** Game busy, or another request is pending: no new launch. */
  disabled: boolean
  onRefresh(): void
  onPlay(server: LauncherServer): void
  onVersion(version: string): void
  onCancelWake(): void
}

function WakeTimer({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return <span aria-hidden className="font-mono text-[13px] text-text-soft">{elapsed}</span>
}

/** Russian agreement: 1, 21, 31… играет; everything else играют. */
const playsOne = (n: number) => n % 10 === 1 && n % 100 !== 11

/** Live count and, for the current MC World account, the site's player names. */
export function PlayerCount({ players, names }: { players: LauncherServer['players']; names?: readonly string[] | undefined }) {
  const { online, max } = players ?? {}
  return (
    <>
      {online !== undefined && max !== undefined && (
        <span className="text-[13px] text-text-soft">
          {online === 0 ? t('servers.nobody') : t(playsOne(online) ? 'servers.playersOne' : 'servers.playersMany', { online, max })}
        </span>
      )}
      {Array.isArray(names) && names.length > 0 && (
        <ul aria-label={t('servers.playerNames')} className="flex basis-full flex-wrap gap-x-2 text-[13px] text-text-soft">
          {names.map((name) => (
            <li key={name} className="flex items-center gap-1 font-mono">
              <PlayerHead nickname={name} size={16} />
              {name}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function ServerRow({ server, gameVersion, versions, disabled, onPlay, onVersion, onCancelWake, join, names }: {
  server: LauncherServer
  join: ServerJoinState | undefined
  names?: string[] | undefined
} & Omit<ServersPanelProps, 'state' | 'onRefresh' | 'playerNames'>) {
  const id = useId()
  const status = statusCopy[server.status]
  const serverVersion = minecraftVersionOf(server.version)
  const mismatch = serverVersion !== null && serverVersion !== gameVersion
  const canSwitch = mismatch && versions.includes(serverVersion)
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-border py-2.5 first:border-t-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p id={`${id}-name`} className="truncate font-semibold" title={server.name}>
          {server.name}
        </p>
        <div className="flex flex-wrap items-baseline gap-x-3">
          {join?.kind === 'waking' ? (
            <>
              <span role="status"><Status tone="busy">{t('servers.waking')}</Status></span>
              <WakeTimer startedAt={join.startedAt} />
            </>
          ) : (
            <>
              <Status tone={status.tone}>{t(status.key)}</Status>
              {server.status === 'online' && (
                <PlayerCount players={server.players} names={names} />
              )}
            </>
          )}
        </div>
        {mismatch && (
          <p className="text-[13px] leading-[1.4] text-accent-2">
            {t('servers.versionMismatch', { server: serverVersion, game: gameVersion })}
            {canSwitch && (
              <>
                {' '}
                <button
                  type="button"
                  className="text-link underline underline-offset-2 hover:text-link-hover disabled:opacity-50"
                  disabled={disabled}
                  onClick={() => onVersion(serverVersion)}
                >
                  {t('servers.switchVersion', { version: serverVersion })}
                </button>
              </>
            )}
          </p>
        )}
      </div>
      <Button
        className="shrink-0"
        variant={join?.kind === 'waking' ? 'ghost' : 'default'}
        aria-label={join?.kind === 'waking' ? t('servers.cancelWake') : t('servers.playOn', { name: server.name })}
        aria-describedby={join?.kind === 'fallback' || join?.kind === 'timeout' ? `${id}-notice` : undefined}
        disabled={join?.kind === 'waking' ? false : disabled}
        onClick={join?.kind === 'waking' ? onCancelWake : () => onPlay(server)}
      >
        {join?.kind === 'waking' ? t('servers.cancelWake') : <><Play size={18} aria-hidden />{t('servers.play')}</>}
      </Button>
      {join?.kind === 'timeout' && (
        <p id={`${id}-notice`} role="alert" className="col-span-2 pt-1 text-[13px] text-danger-text">{t('servers.wakeTimeout')}</p>
      )}
      {join?.kind === 'fallback' && (
        <p id={`${id}-notice`} role="status" className="col-span-2 pt-1 text-[13px] text-text-soft">{t('servers.offlineHint')}</p>
      )}
    </li>
  )
}

/** "Серверы MC World" (item #61): the servers marked on the site, each with a one-click join. */
export function ServersPanel({ state, playerNames, gameVersion, versions, disabled, onRefresh, onPlay, onVersion, onCancelWake }: ServersPanelProps) {
  const id = useId()
  const loading = state?.loading ?? true
  const nothing = !state || state.source === null
  const waking = state?.join?.kind === 'waking'
  return (
    <section aria-labelledby={`${id}-title`} aria-busy={loading} className="servers-panel">
      <div className="flex items-center justify-between gap-2 pl-4">
        <h2 id={`${id}-title`} className="text-lg leading-[1.3] font-semibold">
          {t('servers.title')}
        </h2>
        <IconButton label={t('servers.refresh')} onClick={onRefresh} disabled={loading || waking}>
          <RotateCw size={18} aria-hidden className={loading ? 'animate-spin' : undefined} />
        </IconButton>
      </div>
      <div className="min-h-0 overflow-y-auto px-4 pb-2">
        {nothing ? (
          <div className="flex flex-col items-start gap-2 py-2">
            {state?.failed ? (
              <>
                <p className="text-sm text-text-soft">{t('servers.failed')}</p>
                <Button onClick={onRefresh} disabled={loading}>
                  <RotateCw size={18} aria-hidden />
                  {t('servers.retry')}
                </Button>
              </>
            ) : (
              <Status tone="busy">{t('servers.loading')}</Status>
            )}
          </div>
        ) : (
          <>
            {state.failed && <p className="pb-1 text-[13px] text-accent-2">{t('servers.stale')}</p>}
            {state.servers.length === 0 ? (
              <p className="py-2 text-sm text-text-soft">{t('servers.empty')}</p>
            ) : (
              <ul>
                {state.servers.map((server) => (
                  <ServerRow key={server.id} server={server} gameVersion={gameVersion} versions={versions}
                    names={playerNames?.[server.id]}
                    disabled={disabled || waking || loading} onPlay={onPlay} onVersion={onVersion}
                    onCancelWake={onCancelWake} join={state.join?.id === server.id ? state.join : undefined} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  )
}
