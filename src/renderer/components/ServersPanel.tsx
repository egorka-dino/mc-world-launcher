import { useId } from 'react'
import { Play, RotateCw } from 'lucide-react'
import { minecraftVersionOf } from '@shared/servers'
import type { LauncherServer, ServerListState, ServerStatus } from '@shared/servers'
import { t } from '../i18n/t'
import { Status } from './Status'
import { Button, IconButton } from './ui/Button'

const statusCopy: Record<ServerStatus, { tone: 'ok' | 'busy' | 'idle'; key: 'servers.online' | 'servers.starting' | 'servers.offline' | 'servers.unknown' }> = {
  online: { tone: 'ok', key: 'servers.online' },
  starting: { tone: 'busy', key: 'servers.starting' },
  offline: { tone: 'idle', key: 'servers.offline' },
  unknown: { tone: 'idle', key: 'servers.unknown' },
}

export interface ServersPanelProps {
  state: ServerListState | undefined
  /** The version the launcher will start (the version select). */
  gameVersion: string
  /** Versions the player can switch to from a version warning. */
  versions: readonly string[]
  /** Game busy, or another request is pending: no new launch. */
  disabled: boolean
  onRefresh(): void
  onPlay(server: LauncherServer): void
  onVersion(version: string): void
}

function ServerRow({ server, gameVersion, versions, disabled, onPlay, onVersion, asleepHintId }: { server: LauncherServer; asleepHintId: string } & Omit<ServersPanelProps, 'state' | 'onRefresh'>) {
  const id = useId()
  const status = statusCopy[server.status]
  const serverVersion = minecraftVersionOf(server.version)
  const mismatch = serverVersion !== null && serverVersion !== gameVersion
  const canSwitch = mismatch && versions.includes(serverVersion)
  // A sleeping (or waking) server starts when someone joins (Exaroton autostart): joining is how you wake it.
  const asleep = server.status === 'offline' || server.status === 'starting'
  return (
    <li className="flex items-center gap-3 border-t border-border py-2.5 first:border-t-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p id={`${id}-name`} className="truncate font-semibold" title={server.name}>
          {server.name}
        </p>
        <span className="flex flex-wrap items-baseline gap-x-3">
          <Status tone={status.tone}>{t(status.key)}</Status>
          {server.status === 'online' && server.players && (
            <span className="text-[13px] text-text-soft">{t('servers.players', { online: server.players.online, max: server.players.max })}</span>
          )}
        </span>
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
        aria-label={t('servers.playOn', { name: server.name })}
        aria-describedby={asleep ? asleepHintId : undefined}
        disabled={disabled}
        onClick={() => onPlay(server)}
      >
        <Play size={18} aria-hidden />
        {t('servers.play')}
      </Button>
    </li>
  )
}

/** "Серверы MC World" (item #61): the servers marked on the site, each with a one-click join. */
export function ServersPanel({ state, gameVersion, versions, disabled, onRefresh, onPlay, onVersion }: ServersPanelProps) {
  const id = useId()
  const loading = state?.loading ?? true
  const nothing = !state || state.source === null
  return (
    <section aria-labelledby={`${id}-title`} aria-busy={loading} className="servers-panel">
      <div className="flex items-center justify-between gap-2 pl-4">
        <h2 id={`${id}-title`} className="text-lg leading-[1.3] font-semibold">
          {t('servers.title')}
        </h2>
        <IconButton label={t('servers.refresh')} onClick={onRefresh} disabled={loading}>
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
            {/* Said once for the list, not on every sleeping row. */}
            {state.servers.some((server) => server.status === 'offline' || server.status === 'starting') && (
              <p id={`${id}-asleep`} className="pb-1 text-[13px] leading-[1.4] text-text-soft">
                {t('servers.offlineHint')}
              </p>
            )}
            {state.servers.length === 0 ? (
              <p className="py-2 text-sm text-text-soft">{t('servers.empty')}</p>
            ) : (
              <ul>
                {state.servers.map((server) => (
                  <ServerRow key={server.id} asleepHintId={`${id}-asleep`} server={server} gameVersion={gameVersion} versions={versions} disabled={disabled} onPlay={onPlay} onVersion={onVersion} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  )
}
