import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { CircleHelp, LoaderCircle, Moon, Play, RotateCw, Server, Sun, Sunrise, Sunset, Users, X } from 'lucide-react'
import { minecraftVersionOf } from '@shared/servers'
import { worldJoin } from '@shared/joinLinks'
import { SERVERS_TABS } from '@shared/settings'
import type { ServersTab } from '@shared/settings'
import type { LauncherServer, ServerJoinState, ServerListState, ServerStatus } from '@shared/servers'
import { t } from '../i18n/t'
import { ShareMenu, directUrl } from './ShareMenu'
import { PlayerHead } from './PlayerHead'
import { Status, StatusIcon } from './Status'
import { Button, IconButton } from './ui/Button'
import { AnchoredPopover } from './ui/AnchoredPopover'

const statusCopy = {
  online: { tone: 'ok', key: 'servers.online', icon: Sun },
  starting: { tone: 'busy', key: 'servers.starting', icon: Sunrise },
  offline: { tone: 'idle', key: 'servers.offline', icon: Moon },
  stopping: { tone: 'idle', key: 'servers.stopping', icon: Sunset },
  unknown: { tone: 'idle', key: 'servers.unknown', icon: CircleHelp },
} as const satisfies Record<ServerStatus, { tone: 'ok' | 'busy' | 'idle'; key: string; icon: unknown }>

export interface ServersPanelProps {
  state: ServerListState | undefined
  playerNames?: Record<string, string[]> | undefined
  namesEnabled?: boolean | undefined
  onRefreshNames?: (() => void) | undefined
  /** The selected version: Play on a server starts the server's own version instead when it can be installed. */
  gameVersion: string
  /** Every version the launcher can install; `undefined` while the list is loading (no warning then). */
  versions: readonly string[] | undefined
  /** Game busy, or another request is pending: no new launch. */
  disabled: boolean
  onRefresh(): void
  onPlay(server: LauncherServer): void
  onCancelWake(): void
  /** The open tab. */
  tab?: ServersTab | undefined
  onTab?: ((tab: ServersTab) => void) | undefined
  /** Another tab than MC World is being refreshed. */
  refreshing?: boolean | undefined
  /** The contents of «Локальные» or «Внешние» while one of them is open. */
  children?: ReactNode
}

function WakeTimer({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return (
    <span aria-hidden className="font-mono text-[13px] text-text-soft">
      {elapsed}
    </span>
  )
}

/** Russian agreement: 1, 21, 31… играет; everything else играют. */
const playsOne = (n: number) => n % 10 === 1 && n % 100 !== 11

/** The public counter is available offline; player names follow the MC World account's existing permissions. */
export function PlayerCount({
  players,
  serverName,
  names,
  loading,
  enabled,
  onRetry,
}: {
  players: NonNullable<LauncherServer['players']>
  serverName?: string
  names?: readonly string[] | undefined
  loading: boolean
  enabled: boolean
  onRetry?: (() => void) | undefined
}) {
  const id = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const { online, max } = players
  const description =
    online === 0
      ? t('servers.nobody')
      : t(playsOne(online) ? 'servers.playersOne' : 'servers.playersMany', { online, max })
  function close(restoreFocus: boolean) {
    if (restoreFocus) anchor.current?.focus()
    setOpen(false)
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="server-count"
        title={description}
        aria-label={description}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close(true) : setOpen(true))}
      >
        {online}/{max}
      </button>
      {open && (
        <AnchoredPopover
          id={id}
          label={t('servers.playerNames')}
          anchor={anchor}
          side="left"
          onDismiss={close}
        >
          <div className="popover-heading">
            <h2 className="flex items-center gap-2">
              <Users size={17} aria-hidden />
              {t('servers.playerNames')}
            </h2>
            <IconButton label={t('common.close')} onClick={() => close(true)}>
              <X size={17} aria-hidden />
            </IconButton>
          </div>
          {serverName && <p className="px-2 pb-2 text-text-soft">{serverName}</p>}
          {online === 0 || names?.length === 0 ? (
            <p className="px-2 pb-2">{t('servers.nobody')}</p>
          ) : !enabled ? (
            <p className="px-2 pb-2">{t('servers.namesAccount')}</p>
          ) : loading ? (
            <p className="px-2 pb-2" role="status">
              <StatusIcon icon={LoaderCircle} spin tone="busy" size={18} label={t('servers.namesLoading')} />
            </p>
          ) : names ? (
            <ul aria-label={t('servers.playerNames')}>
              {names.map((name, index) => (
                <li
                  key={`${name}-${index}`}
                  className="flex items-center gap-2 p-1.5 font-mono wrap-anywhere"
                >
                  <PlayerHead nickname={name} size={26} />
                  {name}
                </li>
              ))}
            </ul>
          ) : (
            <div className="px-2 pb-2">
              <p role="alert" className="pb-2">
                {t('servers.namesFailed')}
              </p>
              <Button onClick={onRetry}>{t('servers.retry')}</Button>
            </div>
          )}
        </AnchoredPopover>
      )}
    </>
  )
}

function ServerRow({
  server,
  gameVersion,
  versions,
  disabled,
  onPlay,
  onCancelWake,
  join,
  names,
  namesLoading,
  namesEnabled,
  onRefreshNames,
}: {
  server: LauncherServer
  join: ServerJoinState | undefined
  names?: string[] | undefined
  namesLoading: boolean
} & Omit<ServersPanelProps, 'state' | 'onRefresh' | 'playerNames' | 'tab' | 'onTab' | 'refreshing' | 'children'>) {
  const id = useId()
  const status = statusCopy[server.status]
  const serverVersion = minecraftVersionOf(server.version)
  // Play starts the server's version itself; only a version the launcher cannot install is worth a word.
  const link = worldJoin(server.id)
  const unavailable = serverVersion !== null && serverVersion !== gameVersion && versions !== undefined && !versions.includes(serverVersion)
  return (
    <li className="server-row">
      <span className={`launcher-tile server-tile ${status.tone}`} aria-hidden>
        <Server size={16} strokeWidth={1.8} />
      </span>
      <div className="min-w-0">
        <p id={`${id}-name`} className="truncate font-semibold" title={server.name}>
          {server.name}
        </p>
        <div className="server-meta">
          {join?.kind === 'waking' ? (
            <>
              <span role="status">
                <Status tone="busy">{t('servers.waking')}</Status>
              </span>
              <WakeTimer startedAt={join.startedAt} />
            </>
          ) : (
            <>
              <StatusIcon icon={status.icon} tone={status.tone} size={13} label={t(status.key)} />
              {serverVersion && <span className="truncate">{serverVersion}</span>}
            </>
          )}
        </div>
      </div>
      {join?.kind !== 'waking' && (
        <div className="server-actions">
          {server.status === 'online' && server.players && (
            <PlayerCount
              players={server.players}
              serverName={server.name}
              names={names}
              loading={namesLoading}
              enabled={Boolean(namesEnabled)}
              onRetry={onRefreshNames}
            />
          )}
          {link && <ShareMenu name={server.name} url={directUrl(link)} />}
        </div>
      )}
      <Button
        className={join?.kind === 'waking' ? 'server-cancel' : 'server-play'}
        variant={join?.kind === 'waking' ? 'ghost' : 'default'}
        title={join?.kind === 'waking' ? t('servers.cancelWake') : t('servers.playOn', { name: server.name })}
        aria-label={
          join?.kind === 'waking' ? t('servers.cancelWake') : t('servers.playOn', { name: server.name })
        }
        aria-describedby={join?.kind === 'fallback' || join?.kind === 'timeout' ? `${id}-notice` : undefined}
        disabled={join?.kind === 'waking' ? false : disabled}
        onClick={join?.kind === 'waking' ? onCancelWake : () => onPlay(server)}
      >
        {join?.kind === 'waking' ? t('servers.cancelWake') : <Play size={15} strokeWidth={1.8} aria-hidden />}
      </Button>
      {unavailable && (
        <p className="server-note text-accent-2">
          {t('servers.versionUnavailable', { server: serverVersion, game: gameVersion })}
        </p>
      )}
      {join?.kind === 'timeout' && (
        <p id={`${id}-notice`} role="alert" className="server-note text-danger-text">
          {t('servers.wakeTimeout')}
        </p>
      )}
      {join?.kind === 'fallback' && (
        <p id={`${id}-notice`} role="status" className="server-note text-text-soft">
          {t('servers.offlineHint')}
        </p>
      )}
    </li>
  )
}

/** The servers marked on the site (item #61), each with a one-click join. */
function WorldServers({
  state,
  playerNames,
  namesEnabled,
  onRefreshNames,
  gameVersion,
  versions,
  disabled,
  onRefresh,
  onPlay,
  onCancelWake,
}: ServersPanelProps) {
  const loading = state?.loading ?? true
  const waking = state?.join?.kind === 'waking'
  if (!state || state.source === null) {
    return (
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
          <span role="status">
            <StatusIcon icon={LoaderCircle} spin tone="busy" size={20} label={t('servers.loading')} />
          </span>
        )}
      </div>
    )
  }
  return (
    <>
      {state.failed && <p className="pb-1 text-[13px] text-accent-2">{t('servers.stale')}</p>}
      {state.servers.length === 0 ? (
        <p className="py-2 text-sm text-text-soft">{t('servers.empty')}</p>
      ) : (
        <ul aria-label={t('servers.title')}>
          {state.servers.map((server) => (
            <ServerRow
              key={server.id}
              server={server}
              gameVersion={gameVersion}
              versions={versions}
              names={playerNames?.[server.id]}
              namesLoading={playerNames === undefined && Boolean(namesEnabled)}
              namesEnabled={namesEnabled}
              onRefreshNames={onRefreshNames}
              disabled={disabled || waking || loading}
              onPlay={onPlay}
              onCancelWake={onCancelWake}
              join={state.join?.id === server.id ? state.join : undefined}
            />
          ))}
        </ul>
      )}
    </>
  )
}

/** Every server the player uses, on the right of the launcher: MC World's, own and friends', third-party ones. */
export function ServersPanel(props: ServersPanelProps) {
  const { state, tab = 'world', onTab, refreshing = false, onRefresh, children } = props
  const id = useId()
  const loading = tab === 'world' ? (state?.loading ?? true) : refreshing
  const waking = state?.join?.kind === 'waking'
  return (
    <section aria-label={t('servers.shortTitle')} aria-busy={loading} className="servers-panel">
      <div className="server-heading">
        <h2 className="text-lg leading-[1.3] font-semibold">
          <span>{t('servers.shortTitle')}</span>
        </h2>
        <IconButton label={t('servers.refresh')} onClick={onRefresh} disabled={loading || (tab === 'world' && waking)}>
          <RotateCw size={18} aria-hidden className={loading ? 'animate-spin' : undefined} />
        </IconButton>
      </div>
      <div
        role="tablist"
        aria-label={t('servers.shortTitle')}
        className="server-tabs"
        onKeyDown={(event) => {
          const at = SERVERS_TABS.indexOf(tab), last = SERVERS_TABS.length - 1
          const next = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[event.key]
          if (next === undefined) return
          event.preventDefault()
          onTab?.(SERVERS_TABS[next]!)
          event.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus()
        }}
      >
        {SERVERS_TABS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`${id}-${name}`}
            aria-selected={tab === name}
            aria-controls={`${id}-panel`}
            tabIndex={tab === name ? 0 : -1}
            onClick={() => onTab?.(name)}
          >
            {t(`servers.tab.${name}`)}
          </button>
        ))}
      </div>
      <div key={tab} role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} className="server-list">
        {tab === 'world' ? <WorldServers {...props} /> : children}
      </div>
    </section>
  )
}
