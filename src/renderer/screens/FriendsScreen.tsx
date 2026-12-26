import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  BadgeCheck, CircleAlert, Crown, Ellipsis, Folder, Globe, GlobeLock, Link2, LoaderCircle, Moon, Play, Plus, Power, Puzzle, RotateCw, Server, SlidersHorizontal, SquareTerminal,
  Sun, CircleHelp, Trash2, Unplug, Users, X,
} from 'lucide-react'
import { toast } from 'sonner'
import type { PublicError } from '@shared/errors'
import { MAX_HOSTED_SERVERS, describePath, shareLink, softwareOf } from '@shared/friends'
import type { FriendServer, FriendsState, HostedPeer, HostedServerState } from '@shared/friends'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { addonKind } from '@shared/addons'
import { formatInviteCode } from '@shared/p2pProtocol'
import { invoke } from '../bridge'
import { ErrorLine } from '../components/ErrorLine'
import { HostedServerDialog, typeLabel } from '../components/HostedServerDialog'
import { PlayerHead } from '../components/PlayerHead'
import { StatusIcon } from '../components/Status'
import { AnchoredPopover } from '../components/ui/AnchoredPopover'
import { Button, IconButton } from '../components/ui/Button'
import { Input } from '../components/ui/Input'
import { Overlay } from '../components/ui/Overlay'
import { t } from '../i18n/t'
import { ServerAddonsScreen } from './ServerAddonsScreen'

const hostedTone = { stopped: 'idle', preparing: 'busy', starting: 'busy', running: 'ok', stopping: 'busy', error: 'error' } as const

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(t('friends.copied'))
  } catch {
    // the clipboard is unavailable: nothing to do
  }
}

/** The rights of a player on this server. Only a nickname confirmed by MC World gets them: any other can be typed by anybody. */
function OperatorButton({ nickname, operator, host, verified, playing, onChange }: {
  nickname: string
  operator: boolean
  host: boolean
  verified: boolean
  playing: boolean
  onChange(on: boolean): Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const locked = host || (!operator && !(verified && playing))
  const label = host ? t('friends.op.host') : locked ? t(verified ? 'friends.op.join' : 'friends.op.account') : t(operator ? 'friends.op.take' : 'friends.op.give', { name: nickname })
  return (
    <IconButton
      wrapperClassName="ml-auto"
      label={label}
      aria-pressed={operator}
      disabled={locked || busy}
      onClick={async () => {
        setBusy(true)
        await onChange(!operator)
        setBusy(false)
      }}
    >
      <Crown size={16} strokeWidth={1.8} aria-hidden />
    </IconButton>
  )
}

function PlayerRow({ nickname, peer, children }: { nickname: string; peer: HostedPeer | undefined; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2 py-1 text-sm">
      <PlayerHead nickname={nickname} size={22} />
      <span className="font-mono">{nickname}</span>
      {peer && <PeerStatus peer={peer} />}
      {children}
    </li>
  )
}

function PeerStatus({ peer }: { peer: HostedPeer }) {
  return (
    <>
      {peer.verified && <StatusIcon icon={BadgeCheck} tone="ok" size={14} label={t('friends.verified')} />}
      {peer.state === 'connecting' && <StatusIcon icon={LoaderCircle} spin tone="busy" size={14} label={t('friends.connecting')} />}
      {peer.state === 'connected' && (
        <span className="font-mono text-[12px] text-text-soft" title={t('friends.connected')}>
          {peer.path ? describePath(peer.path) : t('friends.connected')}
        </span>
      )}
      {peer.state === 'failed' && <StatusIcon icon={CircleAlert} tone="error" size={14} label={`${t('friends.failed')}: ${peer.reason ?? ''}`} />}
    </>
  )
}

function ServerActions({ hosted, busy, running, onSite, onEdit, onLog, onFolder, onDelete }: {
  hosted: HostedServerState
  busy: boolean
  running: boolean
  onSite(): void
  onEdit(): void
  onLog(): void
  onFolder(): void
  onDelete(): void
}) {
  const anchor = useRef<HTMLButtonElement>(null)
  const id = useId()
  const [focus, setFocus] = useState<'first' | 'last' | null>(null)
  const label = t('friends.actions', { name: hosted.name })
  function dismiss(restoreFocus: boolean) {
    if (restoreFocus) anchor.current?.focus()
    setFocus(null)
  }

  return (
    <>
      <IconButton
        ref={anchor}
        className="hosted-action"
        label={label}
        aria-haspopup="menu"
        aria-expanded={focus !== null}
        aria-controls={focus ? id : undefined}
        onClick={() => focus ? dismiss(true) : setFocus('first')}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          setFocus(event.key === 'ArrowUp' ? 'last' : 'first')
        }}
      >
        <Ellipsis size={18} aria-hidden />
      </IconButton>
      {focus && (
        <AnchoredPopover id={id} label={label} anchor={anchor} side="below-end" onDismiss={dismiss} menuFocus={focus}>
          {hosted.site !== null && (
            <button type="button" className="hosted-menu-item" role="menuitemcheckbox" aria-label={t('friends.site.label')} aria-checked={hosted.site} tabIndex={-1}
              onClick={() => { dismiss(true); onSite() }}>
              <Globe size={16} aria-hidden />
              {t('friends.site.label')}
              <span aria-hidden className={hosted.site ? 'ml-auto text-accent' : 'ml-auto text-text-soft'}>
                {t(hosted.site ? 'friends.site.enabled' : 'friends.site.disabled')}
              </span>
            </button>
          )}
          <button type="button" className="hosted-menu-item" role="menuitem" aria-disabled={running || busy} tabIndex={-1}
            onClick={() => { if (!running && !busy) { dismiss(true); onEdit() } }}>
            <SlidersHorizontal size={16} aria-hidden />
            {t('friends.edit')}
          </button>
          <button type="button" className="hosted-menu-item" role="menuitem" tabIndex={-1}
            onClick={() => { dismiss(true); onLog() }}>
            <SquareTerminal size={16} aria-hidden />
            {t('friends.log')}
          </button>
          <button type="button" className="hosted-menu-item" role="menuitem" tabIndex={-1}
            onClick={() => { dismiss(true); onFolder() }}>
            <Folder size={16} aria-hidden />
            {t('friends.folder')}
          </button>
          <div role="separator" className="my-1 border-t border-border" />
          <button type="button" className="hosted-menu-item text-danger-text" role="menuitem" aria-disabled={busy} tabIndex={-1}
            onClick={() => { if (!busy) { dismiss(true); onDelete() } }}>
            <Trash2 size={16} aria-hidden />
            {t('friends.delete')}
          </button>
        </AnchoredPopover>
      )}
    </>
  )
}

function HostedServer({ bridge, hosted, host, other, perform, onEdit, onLog, onAddons, focusAddons }: {
  bridge: LauncherBridge
  hosted: HostedServerState
  /** The nickname of the host. */
  host: string | null
  /** The name of another server that runs now: only one can. */
  other: string | undefined
  perform(action: () => Promise<IpcResult<unknown>>): Promise<void>
  onEdit(): void
  onLog(): void
  onAddons(): void
  /** The player has just come back from the plugins of this server. */
  focusAddons: boolean
}) {
  const busy = hosted.status === 'preparing' || hosted.status === 'starting' || hosted.status === 'stopping'
  const running = hosted.status === 'running'
  const [confirm, setConfirm] = useState(false)
  const { addons } = hosted, plugins = addonKind(hosted) === 'plugin'
  const addonsLabel = addons ? `${t(plugins ? 'addons.plugins' : 'addons.mods')} · ${addons.count}` : t('friends.noAddons')
  const failed = hosted.error?.code === 'SERVER_FAILED' || hosted.error?.code === 'ADDON_FAILED'
  // Who plays without a connection of a friend plays on this computer: the host.
  const local = hosted.players.filter((name) => name === host || !hosted.peers.some((p) => p.nickname === name))
  // A friend with the nickname of the host is connected but never let into the game.
  const isHost = (name: string) => name.toLowerCase() === host?.toLowerCase()
  const crown = (nickname: string, peer?: HostedPeer) => (
    <OperatorButton
      nickname={nickname}
      operator={hosted.operators.includes(nickname)}
      host={isHost(nickname)}
      verified={peer?.verified ?? false}
      playing={hosted.players.includes(nickname)}
      onChange={(on) => perform(() => bridge.friends.operator(hosted.id, nickname, on))}
    />
  )
  return (
    <li className="min-w-0 space-y-2" aria-label={hosted.name}>
      <div className="flex items-center gap-3 max-[800px]:gap-2">
        <span className={`launcher-tile server-tile ${hostedTone[hosted.status] === 'error' ? 'idle' : hostedTone[hosted.status]}`} aria-hidden>
          <Server size={16} strokeWidth={1.8} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold" title={hosted.name}>{hosted.name}</p>
          <div className="server-meta">
            <StatusIcon
              icon={busy ? LoaderCircle : running ? Sun : hosted.status === 'error' ? CircleAlert : Moon}
              spin={busy}
              tone={hostedTone[hosted.status]}
              size={13}
              label={t(`friends.status.${hosted.status}`)}
            />
            <span>{hosted.config.version}</span>
            <span>{typeLabel[softwareOf(hosted)]}</span>
            {hosted.site !== null && (
              <StatusIcon
                icon={hosted.site ? Globe : GlobeLock}
                tone={hosted.site ? 'ok' : 'idle'}
                size={13}
                label={`${t('friends.site.label')}: ${t(hosted.site ? 'friends.site.enabled' : 'friends.site.disabled')}`}
              />
            )}
            {running && (
              <StatusIcon icon={Link2} tone={hosted.online ? 'ok' : 'warn'} size={13} label={t(hosted.online ? 'friends.online' : 'friends.notOnline')} />
            )}
            {addons?.restart && <StatusIcon icon={RotateCw} tone="warn" size={13} label={t('addons.restart')} />}
            {hosted.players.length > 0 && (
              <span className="inline-flex items-center gap-1" title={hosted.players.join(', ')}>
                <StatusIcon icon={Users} tone="ok" size={13} label={t('friends.playing')} />
                {hosted.players.length}
              </span>
            )}
            {hosted.status === 'preparing' && hosted.progress !== undefined && <span>{Math.round(hosted.progress * 100)}%</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div className="w-28 max-[800px]:w-26">
            {hosted.code && (
              <Button className="w-full font-mono" title={t('friends.copyLink')} onClick={() => void copyText(shareLink(hosted.code!))}>
                {formatInviteCode(hosted.code)}
              </Button>
            )}
          </div>
          <IconButton
            className={`hosted-action ${addons ? 'hosted-addons' : 'hosted-addons-unavailable'}`}
            label={addonsLabel}
            disabled={!addons}
            aria-busy={addons?.busy}
            autoFocus={focusAddons}
            onClick={onAddons}
          >
            {addons?.busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <Puzzle size={18} strokeWidth={1.8} aria-hidden />}
            {addons && (
              <span className={`hosted-addon-count ${addons.count > 0 ? 'hosted-addon-count-installed' : ''}`} aria-hidden>
                {addons.count}
              </span>
            )}
          </IconButton>
          <IconButton
            className="hosted-action"
            label={other ? t('friends.otherRuns', { name: other }) : t(running || busy ? 'friends.stop' : 'friends.start')}
            disabled={hosted.status === 'stopping' || other !== undefined}
            aria-pressed={running}
            onClick={() => void perform(() => (running || busy ? bridge.friends.stop : bridge.friends.start)(hosted.id))}
          >
            <Power size={18} strokeWidth={1.8} aria-hidden />
          </IconButton>
          <IconButton className="hosted-action" label={t('friends.playOwn')} disabled={!running} onClick={() => void perform(() => bridge.friends.playOwn(hosted.id))}>
            <Play size={18} strokeWidth={1.8} aria-hidden />
          </IconButton>
          <ServerActions
            hosted={hosted}
            busy={busy}
            running={running}
            onSite={() => void perform(() => bridge.friends.site(hosted.id, !hosted.site))}
            onEdit={onEdit}
            onLog={onLog}
            onFolder={() => void perform(() => bridge.friends.openServerDir(hosted.id))}
            onDelete={() => setConfirm(true)}
          />
        </div>
      </div>
      {hosted.status === 'preparing' && hosted.progress !== undefined && (
        <progress className="h-1.5 w-full accent-[var(--color-accent)]" value={hosted.progress} max={1} />
      )}
      {hosted.error && (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorLine error={hosted.error} />
          {failed && (addons?.culprit ? (
            <Button disabled={addons.busy} onClick={() => void perform(() => bridge.friends.addonChange(hosted.id, { action: 'disable', file: addons.culprit!.file }))}>
              {t('addons.turnOff', { name: addons.culprit.title })}
            </Button>
          ) : (
            <>
              {addons !== null && addons.count > 0 && <Button onClick={onAddons}>{t(plugins ? 'addons.openPlugins' : 'addons.openMods')}</Button>}
              <Button onClick={onLog}>{t('friends.log')}</Button>
            </>
          ))}
        </div>
      )}
      {running && hosted.peers.length + local.length > 0 && (
        <ul aria-label={t('friends.players')} className="border-t border-border pt-1">
          {local.map((name) => <PlayerRow key={name} nickname={name} peer={undefined}>{crown(name)}</PlayerRow>)}
          {hosted.peers.map((peer) => <PlayerRow key={peer.peer} nickname={peer.nickname} peer={peer}>{!isHost(peer.nickname) && crown(peer.nickname, peer)}</PlayerRow>)}
        </ul>
      )}
      {confirm && (
        <Overlay aria-label={t('friends.delete')} className="w-[380px]" onDismiss={() => setConfirm(false)}>
          <div className="space-y-4 p-5">
            <p>{t('friends.deleteConfirm')}</p>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setConfirm(false)}>{t('friends.cancel')}</Button>
              <Button variant="danger" onClick={() => { setConfirm(false); void perform(() => bridge.friends.remove(hosted.id)) }}>{t('friends.delete')}</Button>
            </div>
          </div>
        </Overlay>
      )}
    </li>
  )
}

/** «Мой сервер», «Мой сервер 2»… */
function suggestName(taken: string[]): string {
  const base = t('friends.defaultName')
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`
    if (!taken.includes(name)) return name
  }
}

/** Whether the MC World site can manage these servers now. */
function SiteLink({ state }: { state: FriendsState['link'] }) {
  const tone = { off: 'idle', connecting: 'busy', on: 'ok' } as const
  return <StatusIcon icon={Globe} tone={tone[state]} size={16} label={t(`friends.link.${state}`)} />
}

function FriendRow({ friend, disabled, onPlay, onForget, onDisconnect }: {
  friend: FriendServer
  disabled: boolean
  onPlay(): void
  onForget(): void
  onDisconnect(): void
}) {
  const c = friend.connection
  const status = friend.online === true
    ? { icon: Sun, tone: 'ok' as const, label: t('friends.serverOnline') }
    : friend.online === false
      ? { icon: Moon, tone: 'idle' as const, label: t('friends.serverOffline') }
      : { icon: CircleHelp, tone: 'idle' as const, label: t('friends.serverUnknown') }
  return (
    <li className="server-row">
      <span className={`launcher-tile server-tile ${status.tone}`} aria-hidden>
        <Server size={16} strokeWidth={1.8} />
      </span>
      <div className="min-w-0">
        <p className="truncate font-semibold" title={friend.name}>{friend.name}</p>
        <div className="server-meta">
          <StatusIcon icon={status.icon} tone={status.tone} size={13} label={status.label} />
          <span>{friend.version}</span>
          {/* The coordinator does not tell Paper from Vanilla, and a friend joins both the same way. */}
          {friend.type === 'fabric' && <span>{typeLabel.fabric}</span>}
          <StatusIcon icon={Crown} tone="idle" size={12} label={t('friends.host')} />
          <span className="font-mono">{friend.hostNickname}</span>
          {c.state === 'connecting' && <StatusIcon icon={LoaderCircle} spin tone="busy" size={13} label={t('friends.connecting')} />}
          {c.state === 'connected' && (
            <StatusIcon icon={Link2} tone="ok" size={13} label={`${t('friends.connected')}${c.path ? ` · ${describePath(c.path)}` : ''}`} />
          )}
        </div>
      </div>
      <div className="col-start-3 flex items-center">
        {c.state === 'connected' && (
          <IconButton label={t('friends.disconnect')} onClick={onDisconnect}>
            <Unplug size={16} strokeWidth={1.8} aria-hidden />
          </IconButton>
        )}
        <IconButton label={t('friends.remove')} onClick={onForget}>
          <X size={16} strokeWidth={1.8} aria-hidden />
        </IconButton>
      </div>
      <Button className="server-play" title={t('friends.playOn', { name: friend.name })} aria-label={t('friends.playOn', { name: friend.name })} disabled={disabled || c.state === 'connecting'} onClick={onPlay}>
        <Play size={15} strokeWidth={1.8} aria-hidden />
      </Button>
      {c.state === 'failed' && (
        <div className="server-note">
          <ErrorLine error={c.reason && !c.error.details ? { ...c.error, details: c.reason } : c.error} />
        </div>
      )}
    </li>
  )
}

/** The player's own server for friends and the friends' servers added by code. */
export function FriendsScreen({ bridge, friends, gameLocked, onNeedNickname }: {
  bridge: LauncherBridge
  friends: FriendsState | undefined
  /** The game is busy (installing, running…): no new launch. */
  gameLocked: boolean
  onNeedNickname(): void
}) {
  const inputId = useId()
  const [dialog, setDialog] = useState<'create' | HostedServerState | null>(null)
  const [log, setLog] = useState<string[] | null>(null)
  const [addons, setAddons] = useState<{ id: string; open: boolean }>()
  const [code, setCode] = useState('')
  const [error, setError] = useState<PublicError>()
  const [adding, setAdding] = useState(false)

  // Online status of the friends' servers while this screen is open.
  useEffect(() => {
    void invoke(bridge.friends.refresh)
    const timer = window.setInterval(() => void invoke(bridge.friends.refresh), 20_000)
    return () => window.clearInterval(timer)
  }, [bridge])

  async function perform(action: () => Promise<IpcResult<unknown>>) {
    setError(undefined)
    const result = await invoke(action)
    if (!result.ok) {
      if (result.error.code === 'NICKNAME_REQUIRED' || result.error.code === 'NICKNAME_INVALID') onNeedNickname()
      else setError(result.error)
    }
  }

  async function add() {
    if (!code.trim()) return
    setAdding(true)
    setError(undefined)
    const result = await invoke(() => bridge.friends.add(code))
    setAdding(false)
    if (result.ok) setCode('')
    else setError(result.error)
  }

  const servers = friends?.servers ?? []
  const active = servers.find((s) => s.status !== 'stopped' && s.status !== 'error')
  const full = servers.length >= MAX_HOSTED_SERVERS
  const opened = addons?.open ? servers.find((s) => s.id === addons.id && s.addons) : undefined
  if (opened) return <ServerAddonsScreen key={opened.id} bridge={bridge} server={opened} onBack={() => setAddons({ id: opened.id, open: false })} />
  return (
    <div className="workspace-page">
      <h1>{t('nav.friends')}</h1>
      <section className="workspace-panel" aria-label={t('friends.myServers')}>
        <div className="mb-2 flex items-center gap-2">
          <h2 className="text-lg font-semibold">{t('friends.myServers')}</h2>
          {(friends?.link === 'off' ? servers.length > 0 : servers.some((s) => s.site)) && <SiteLink state={friends!.link} />}
          {servers.length > 0 && (
            <IconButton wrapperClassName="ml-auto" label={t(full ? 'friends.tooMany' : 'friends.create')} disabled={full} onClick={() => setDialog('create')}>
              <Plus size={18} strokeWidth={1.8} aria-hidden />
            </IconButton>
          )}
        </div>
        {!friends ? (
          <StatusIcon icon={LoaderCircle} spin tone="busy" size={20} label={t('app.load')} />
        ) : servers.length ? (
          <ul className="grid gap-3">
            {servers.map((server) => (
              <HostedServer
                key={server.id}
                bridge={bridge}
                hosted={server}
                host={friends.nickname}
                other={active && active.id !== server.id ? active.name : undefined}
                perform={perform}
                onEdit={() => setDialog(server)}
                onAddons={() => setAddons({ id: server.id, open: true })}
                focusAddons={addons?.id === server.id}
                onLog={async () => {
                  const r = await invoke(() => bridge.friends.serverLog(server.id))
                  setLog(r.ok ? r.value : [])
                }}
              />
            ))}
          </ul>
        ) : (
          <Button variant="primary" onClick={() => setDialog('create')}>
            <Plus size={16} aria-hidden />
            {t('friends.create')}
          </Button>
        )}
      </section>
      <section className="workspace-panel mt-3" aria-label={t('friends.friendServers')}>
        <h2 className="mb-2 text-lg font-semibold">{t('friends.friendServers')}</h2>
        <form className="mb-2 flex items-center gap-1" onSubmit={(event) => { event.preventDefault(); void add() }}>
          <Input
            id={inputId}
            aria-label={t('friends.code')}
            placeholder="XXXX-XXXX"
            className="min-w-0 flex-1 font-mono"
            value={code}
            maxLength={300}
            onChange={(event) => setCode(event.currentTarget.value)}
          />
          <IconButton type="submit" label={t('friends.add')} disabled={adding || !code.trim()}>
            {adding ? <LoaderCircle size={18} className="animate-spin" aria-hidden /> : <Plus size={18} strokeWidth={1.8} aria-hidden />}
          </IconButton>
        </form>
        {friends && friends.friends.length > 0 && (
          <ul className="grid gap-1">
            {friends.friends.map((friend) => (
              <FriendRow
                key={friend.code}
                friend={friend}
                disabled={gameLocked}
                onPlay={() => void perform(() => bridge.friends.play(friend.code))}
                onForget={() => void perform(() => bridge.friends.forget(friend.code))}
                onDisconnect={() => void perform(() => bridge.friends.disconnect(friend.code))}
              />
            ))}
          </ul>
        )}
      </section>
      <div className="mt-3">
        <ErrorLine error={error} />
      </div>
      {dialog && (
        <HostedServerDialog
          initial={dialog === 'create' ? undefined : dialog.config}
          software={dialog === 'create' ? undefined : softwareOf(dialog)}
          suggestedName={suggestName(servers.map((s) => s.name))}
          onSubmit={(name, config, acceptEula) => (dialog === 'create' ? bridge.friends.create(name, config, acceptEula) : bridge.friends.update(dialog.id, config))}
          onDismiss={() => setDialog(null)}
        />
      )}
      {log && (
        <Overlay aria-label={t('friends.log')} className="w-[min(760px,92vw)]" onDismiss={() => setLog(null)}>
          <div className="space-y-3 p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">{t('friends.log')}</h2>
              <IconButton label={t('common.close')} onClick={() => setLog(null)}>
                <X size={17} aria-hidden />
              </IconButton>
            </div>
            <pre className="max-h-[60vh] overflow-auto rounded-sm bg-code-bg p-3 font-mono text-[12px] text-code-text">{log.join('\n') || '—'}</pre>
          </div>
        </Overlay>
      )}
    </div>
  )
}
