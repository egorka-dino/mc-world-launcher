import { CircleAlert, Folder, LoaderCircle, Puzzle, RotateCw, X } from 'lucide-react'
import type { MissingModsState } from '@shared/friendMods'
import type { FriendServer } from '@shared/friends'
import type { LauncherBridge } from '@shared/ipc'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { ErrorLine } from './ErrorLine'
import { Progress } from './Progress'
import { StatusIcon } from './Status'
import { Button, IconButton } from './ui/Button'
import { Overlay } from './ui/Overlay'

/** The mods of a friend's server are being put in place: nothing else can be started. */
export const preparesMods = ({ mods }: FriendServer): boolean => mods?.state === 'checking' || mods?.state === 'installing'

/** In the line with the status of the server. */
export function FriendModsIcon({ friend: { mods } }: { friend: FriendServer }) {
  if (mods?.state === 'checking') return <StatusIcon icon={LoaderCircle} spin tone="busy" size={13} label={t('serverMods.checking')} />
  if (mods?.state === 'ready' && mods.replaced.length > 0) return <StatusIcon icon={Puzzle} tone="busy" size={13} label={t('serverMods.replaced', { names: mods.replaced.join(', ') })} />
  return null
}

/** Under the row of the server: how the installation goes, or what went wrong. */
export function FriendModsNote({ bridge, friend, locked, onPlay }: { bridge: LauncherBridge; friend: FriendServer; locked: boolean; onPlay(): void }) {
  const { mods } = friend
  if (mods?.state === 'installing') {
    const label = t('serverMods.installing'), percent = Math.floor((mods.done / Math.max(mods.total, 1)) * 100)
    return (
      <div className="server-note flex items-center gap-2">
        <Puzzle size={14} aria-hidden className="shrink-0" />
        <div className="flex min-w-0 flex-1" title={label}><Progress label={label} percent={percent} /></div>
        <span className="text-[12px] text-text-soft">{percent}%</span>
        <IconButton label={t('action.cancel')} onClick={() => void invoke(() => bridge.friends.disconnect(friend.code))}>
          <X size={14} aria-hidden />
        </IconButton>
      </div>
    )
  }
  if (mods?.state === 'failed') {
    return (
      <div className="server-note flex items-center gap-2">
        <ErrorLine error={mods.error} />
        <IconButton wrapperClassName="ml-auto" label={t('action.retry')} disabled={locked} onClick={onPlay}>
          <RotateCw size={14} aria-hidden />
        </IconButton>
      </div>
    )
  }
  return null
}

/** Modrinth does not know some mods of the server: the launcher never gets such files itself. */
export function UnknownModsDialog({ bridge, friend, onPlay }: { bridge: LauncherBridge; friend: FriendServer; onPlay(without: string[]): void }) {
  if (friend.mods?.state !== 'unknown') return null
  const { mods } = friend.mods
  const cancel = () => void invoke(() => bridge.friends.disconnect(friend.code))
  return (
    <Overlay aria-label={t('serverMods.unknownTitle')} className="w-[440px]" onDismiss={cancel}>
      <div className="space-y-4 p-5">
        <h2 className="text-lg font-semibold">{t('serverMods.unknownTitle')}</h2>
        <ul className="max-h-[30vh] list-disc overflow-auto pl-5">
          {mods.map((mod) => <li key={mod.id} title={mod.id}>{mod.name}</li>)}
        </ul>
        <p className="text-sm text-text-soft">{t('serverMods.unknownHint')}</p>
        <div className="flex items-center justify-end gap-2">
          <IconButton wrapperClassName="mr-auto" label={t('settings.openFolder')} onClick={() => void invoke(bridge.shell.openGameDir)}>
            <Folder size={18} strokeWidth={1.8} aria-hidden />
          </IconButton>
          <Button onClick={cancel}>{t('friends.cancel')}</Button>
          <Button variant="primary" onClick={() => onPlay(mods.map((mod) => mod.id))}>{t('serverMods.playWithout')}</Button>
        </div>
      </div>
    </Overlay>
  )
}

/** After the server did not let the game in: which mods it needs, and a way to get them when that is certain. */
export function MissingModsBanner({ bridge, missing }: { bridge: LauncherBridge; missing: MissingModsState }) {
  const { mods, status, progress = 0, error } = missing
  const known = mods.filter((mod) => mod.title !== null), copy = error && errorCopy(error)
  const names = mods.map((mod) => mod.title ?? mod.id).join(', ')
  return (
    <section role="status" className="mx-[var(--window-gutter)] mb-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-accent-3 bg-panel px-4 py-2 min-[900px]:flex-nowrap">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {copy ? <CircleAlert size={20} aria-hidden className="mt-0.5 shrink-0 text-danger-text" /> : <Puzzle size={20} aria-hidden className="mt-0.5 shrink-0 text-accent-3" />}
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{t('serverMods.missing', { names })}</p>
          {status === 'installing' && <Progress label={t('serverMods.installing')} percent={progress * 100} />}
          {status === 'installed' && <p className="text-sm text-text-soft">{t('serverMods.again')}</p>}
          {status === 'ready' && (copy ? <p className="text-sm text-danger-text" title={error.details}>{copy.title}. {copy.hint}</p>
            : known.length < mods.length && <p className="text-sm text-text-soft">{t('serverMods.notFound', { names: mods.filter((mod) => mod.title === null).map((mod) => mod.id).join(', ') })}</p>)}
        </div>
      </div>
      <div className="ml-auto flex items-center gap-1.5">
        {status === 'searching' && <StatusIcon icon={LoaderCircle} spin tone="busy" size={18} label={t('serverMods.searching')} />}
        {status === 'ready' && (known.length > 0 || error) && (
          <Button variant="primary" className="px-3 text-sm" onClick={() => void invoke(bridge.missingMods.install)}>{t(error ? 'action.retry' : 'addons.install')}</Button>
        )}
        <IconButton label={t('common.close')} tooltip="top" onClick={() => void invoke(bridge.missingMods.dismiss)}>
          <X size={18} aria-hidden />
        </IconButton>
      </div>
    </section>
  )
}
