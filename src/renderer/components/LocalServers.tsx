import { useState } from 'react'
import { CircleAlert, Link2, LoaderCircle, Play, Plus, Power, Server, Users } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import { shareLink, softwareOf } from '@shared/friends'
import type { FriendServer, FriendsState, HostedServerState } from '@shared/friends'
import { friendJoin } from '@shared/joinLinks'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { ErrorLine } from './ErrorLine'
import { typeLabel } from './HostedServerDialog'
import { HostedStatus, activeHosted, friendStatus, hostedPlay, hostedPower, hostedTile } from './HostedParts'
import { FriendModsIcon, FriendModsNote, preparesMods } from './ServerMods'
import { ShareMenu, directUrl } from './ShareMenu'
import { StatusIcon } from './Status'
import { AddField } from './ui/AddField'
import { Button } from './ui/Button'

function OwnRow({ bridge, hosted, other, locked, onPower, onPlay }: {
  bridge: LauncherBridge
  hosted: HostedServerState
  other: string | undefined
  locked: boolean
  onPower(action: () => Promise<IpcResult<unknown>>): void
  onPlay(): void
}) {
  const power = hostedPower(bridge, hosted, other), play = hostedPlay(hosted, other)
  return (
    <li className="server-row" aria-label={hosted.name}>
      <span className={`launcher-tile server-tile ${hostedTile(hosted)}`} aria-hidden>
        <Server size={16} strokeWidth={1.8} />
      </span>
      <div className="min-w-0">
        <p className="truncate font-semibold" title={hosted.name}>{hosted.name}</p>
        <div className="server-meta">
          <HostedStatus hosted={hosted} />
          <span>{hosted.config.version}</span>
          <span>{typeLabel[softwareOf(hosted)]}</span>
          {hosted.players.length > 0 && (
            <span className="inline-flex items-center gap-1" title={hosted.players.join(', ')}>
              <StatusIcon icon={Users} tone="ok" size={13} label={t('friends.playing')} />
              {hosted.players.length}
            </span>
          )}
          {hosted.status === 'preparing' && hosted.progress !== undefined && <span>{Math.round(hosted.progress * 100)}%</span>}
        </div>
      </div>
      <div className="server-actions">
        {hosted.code !== null && <ShareMenu name={hosted.name} url={shareLink(hosted.code)} />}
        <Button className="server-action" title={power.label} aria-label={power.label} aria-pressed={power.pressed} disabled={power.disabled} onClick={() => onPower(power.toggle)}>
          <Power size={15} strokeWidth={1.8} aria-hidden />
        </Button>
      </div>
      <Button className="server-play" title={play.label} aria-label={play.label} disabled={locked || play.disabled} onClick={onPlay}>
        <Play size={15} strokeWidth={1.8} aria-hidden />
      </Button>
      {hosted.error && <div className="server-note"><ErrorLine error={hosted.error} /></div>}
    </li>
  )
}

function FriendRow({ bridge, friend, locked, onPlay }: { bridge: LauncherBridge; friend: FriendServer; locked: boolean; onPlay(): void }) {
  const { connection } = friend, status = friendStatus(friend)
  const label = t('friends.playOn', { name: friend.name }), link = friendJoin(friend.code)
  return (
    <li className="server-row" aria-label={friend.name}>
      <span className="launcher-tile server-tile busy" aria-hidden>
        <Users size={16} strokeWidth={1.8} />
      </span>
      <div className="min-w-0">
        <p className="truncate font-semibold" title={`${friend.name} · ${friend.hostNickname}`}>{friend.name}</p>
        <div className="server-meta">
          <StatusIcon icon={status.icon} tone={status.tone} size={13} label={status.label} />
          <span>{friend.version}</span>
          {friend.type === 'fabric' && <span>{typeLabel.fabric}</span>}
          {connection.state === 'connecting' && <StatusIcon icon={LoaderCircle} spin tone="busy" size={13} label={t('friends.connecting')} />}
          {connection.state === 'connected' && <StatusIcon icon={Link2} tone="ok" size={13} label={t('friends.connected')} />}
          {connection.state === 'failed' && <StatusIcon icon={CircleAlert} tone="error" size={13} label={errorCopy(connection.error).title} />}
          <FriendModsIcon friend={friend} />
        </div>
      </div>
      {link && <ShareMenu name={friend.name} url={directUrl(link)} />}
      <Button className="server-play" title={label} aria-label={label} disabled={locked || connection.state === 'connecting'} onClick={onPlay}>
        <Play size={15} strokeWidth={1.8} aria-hidden />
      </Button>
      <FriendModsNote bridge={bridge} friend={friend} locked={locked} onPlay={onPlay} />
    </li>
  )
}

/** The tab «Локальные»: own and friends' servers, ready to play. They are made and set up in «Друзья». */
export function LocalServers({ bridge, friends, locked, onLaunch, onCreate }: {
  bridge: LauncherBridge
  friends: FriendsState | undefined
  /** The game is busy: no new launch. */
  locked: boolean
  onLaunch(action: () => Promise<IpcResult<void>>): void
  /** Opens «Друзья», where servers are created. */
  onCreate(): void
}) {
  const [error, setError] = useState<PublicError>()
  if (!friends) {
    return (
      <span role="status">
        <StatusIcon icon={LoaderCircle} spin tone="busy" size={20} label={t('servers.loading')} />
      </span>
    )
  }
  const active = activeHosted(friends.servers)
  async function power(action: () => Promise<IpcResult<unknown>>) {
    setError(undefined)
    const result = await invoke(action)
    if (!result.ok) setError(result.error)
  }
  // The row of the server says it already.
  const told = friends.servers.some((s) => s.error?.code === error?.code)
  return (
    <>
      <section aria-label={t('friends.myServers')}>
        <h3 className="server-group">{t('friends.myServers')}</h3>
        {friends.servers.length > 0 ? (
          <ul>
            {friends.servers.map((hosted) => (
              <OwnRow
                key={hosted.id}
                bridge={bridge}
                hosted={hosted}
                other={active && active.id !== hosted.id ? active.name : undefined}
                locked={locked}
                onPower={(action) => void power(action)}
                onPlay={() => onLaunch(() => bridge.friends.playOwn(hosted.id))}
              />
            ))}
          </ul>
        ) : (
          <Button className="w-full" onClick={onCreate}>
            <Plus size={16} strokeWidth={1.8} aria-hidden />
            {t('friends.create')}
          </Button>
        )}
        {!told && <ErrorLine error={error} />}
      </section>
      <section aria-label={t('friends.friendServers')}>
        <h3 className="server-group">{t('friends.friendServers')}</h3>
        {friends.friends.length > 0 && (
          <ul>
            {friends.friends.map((friend) => (
              <FriendRow key={friend.code} bridge={bridge} friend={friend} locked={locked || friends.friends.some(preparesMods)} onPlay={() => onLaunch(() => bridge.friends.play(friend.code))} />
            ))}
          </ul>
        )}
        <AddField label={t('friends.code')} placeholder="XXXX-XXXX" addLabel={t('friends.add')} onAdd={(code) => bridge.friends.add(code)} />
      </section>
    </>
  )
}
