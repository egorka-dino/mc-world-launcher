import { CircleAlert, CircleHelp, LoaderCircle, Moon, Sun } from 'lucide-react'
import type { FriendServer, HostedServerState } from '@shared/friends'
import type { LauncherBridge } from '@shared/ipc'
import { t } from '../i18n/t'
import { StatusIcon } from './Status'

/** What «Друзья» and the servers panel say and do the same way about own and friends' servers. */

export const hostedTone = { stopped: 'idle', preparing: 'busy', starting: 'busy', running: 'ok', stopping: 'busy', error: 'error' } as const
export const hostedTile = (hosted: HostedServerState) => (hosted.status === 'error' ? 'idle' : hostedTone[hosted.status])
export const isHostedBusy = ({ status }: HostedServerState) => status === 'preparing' || status === 'starting' || status === 'stopping'
/** The server that works now: only one can. */
export const activeHosted = (servers: readonly HostedServerState[]) => servers.find((s) => s.status !== 'stopped' && s.status !== 'error')

export function HostedStatus({ hosted }: { hosted: HostedServerState }) {
  const busy = isHostedBusy(hosted)
  return (
    <StatusIcon
      icon={busy ? LoaderCircle : hosted.status === 'running' ? Sun : hosted.status === 'error' ? CircleAlert : Moon}
      spin={busy}
      tone={hostedTone[hosted.status]}
      size={13}
      label={t(`friends.status.${hosted.status}`)}
    />
  )
}

/** The power button. `other`: the name of another server that works now. */
export function hostedPower(bridge: LauncherBridge, hosted: HostedServerState, other: string | undefined) {
  const on = hosted.status === 'running' || isHostedBusy(hosted)
  return {
    label: other ? t('friends.otherRuns', { name: other }) : t(on ? 'friends.stop' : 'friends.start'),
    disabled: hosted.status === 'stopping' || other !== undefined,
    pressed: hosted.status === 'running',
    toggle: () => (on ? bridge.friends.stop : bridge.friends.start)(hosted.id),
  }
}

/** Play joins a working server; a stopped one is started first. */
export function hostedPlay(hosted: HostedServerState, other: string | undefined) {
  return {
    label: other ? t('friends.otherRuns', { name: other }) : t('friends.playOwn'),
    disabled: hosted.status === 'stopping' || other !== undefined,
  }
}

export function friendStatus(friend: FriendServer) {
  return friend.online === true
    ? { icon: Sun, tone: 'ok' as const, label: t('friends.serverOnline') }
    : friend.online === false
      ? { icon: Moon, tone: 'idle' as const, label: t('friends.serverOffline') }
      : { icon: CircleHelp, tone: 'idle' as const, label: t('friends.serverUnknown') }
}
