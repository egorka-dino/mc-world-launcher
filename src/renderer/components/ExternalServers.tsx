import { useEffect, useId, useRef, useState } from 'react'
import { Globe, KeyRound, LoaderCircle, Moon, Play, SlidersHorizontal, Sun, Trash2 } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import { EXTERNAL_STATUS_INTERVAL_MS, SERVER_NAME_MAX } from '@shared/externalServers'
import type { ExternalServer, ExternalServersState } from '@shared/externalServers'
import { externalJoin } from '@shared/joinLinks'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { invoke } from '../bridge'
import { t } from '../i18n/t'
import { documentPollerEnv, startPolling } from '../lib/statusPoller'
import { ErrorLine } from './ErrorLine'
import { ShareMenu, directUrl } from './ShareMenu'
import { StatusIcon } from './Status'
import { ActionMenu, MenuItem } from './ui/ActionMenu'
import { AddField } from './ui/AddField'
import { Button } from './ui/Button'
import { Input } from './ui/Input'
import { Overlay } from './ui/Overlay'

const statusCopy = {
  checking: { icon: LoaderCircle, tone: 'busy', key: 'external.checking' },
  online: { icon: Sun, tone: 'ok', key: 'servers.online' },
  offline: { icon: Moon, tone: 'idle', key: 'external.offline' },
} as const

/** 48213 → 48K: big networks fit into the narrow row; the whole number is in the tooltip. */
const short = (n: number) => (n < 10_000 ? String(n) : n < 1_000_000 ? `${Math.floor(n / 1000)}K` : `${Math.floor(n / 1_000_000)}M`)

function Row({ server, locked, onPlay, onEdit, onRemove }: {
  server: ExternalServer
  locked: boolean
  onPlay(): void
  onEdit(): void
  onRemove(): void
}) {
  const noteId = useId()
  const status = statusCopy[server.status]
  const label = t('servers.playOn', { name: server.name })
  // None for a server on this computer: nobody else can get there by its address.
  const link = externalJoin(server.address)
  return (
    <li className="server-row" aria-label={server.name}>
      <span className={`launcher-tile server-tile ${status.tone}`} aria-hidden>
        {server.icon ? <img src={server.icon} alt="" className="server-icon" draggable={false} /> : <Globe size={16} strokeWidth={1.8} />}
      </span>
      <div className="min-w-0">
        <p className="truncate font-semibold" title={server.name === server.address ? server.name : `${server.name} · ${server.address}`}>{server.name}</p>
        <div className="server-meta">
          <StatusIcon icon={status.icon} spin={server.status === 'checking'} tone={status.tone} size={13} label={t(status.key)} />
          {server.version && <span>{server.version}</span>}
          {server.players && (
            <span className="font-mono" title={t('external.players', { online: server.players.online, max: server.players.max })}>
              {short(server.players.online)}/{short(server.players.max)}
            </span>
          )}
          {server.checksLicense && <StatusIcon icon={KeyRound} tone="warn" size={13} label={t('external.license')} />}
        </div>
      </div>
      <div className="server-actions">
        {link && <ShareMenu name={server.name} url={directUrl(link)} />}
        <ActionMenu compact label={t('friends.actions', { name: server.name })}>
          <MenuItem onPick={onEdit}>
            <SlidersHorizontal size={16} aria-hidden />
            {t('friends.edit')}
          </MenuItem>
          <MenuItem danger onPick={onRemove}>
            <Trash2 size={16} aria-hidden />
            {t('friends.delete')}
          </MenuItem>
        </ActionMenu>
      </div>
      <Button className="server-play" title={label} aria-label={label} aria-busy={server.joining} aria-describedby={server.refused ? noteId : undefined} disabled={locked || server.joining} onClick={onPlay}>
        {server.joining ? <LoaderCircle size={15} className="animate-spin" aria-hidden /> : <Play size={15} strokeWidth={1.8} aria-hidden />}
      </Button>
      {server.refused && <p id={noteId} role="alert" className="server-note text-danger-text">{t(server.checksLicense ? 'external.refused' : 'external.notJoined')}</p>}
    </li>
  )
}

function EditDialog({ server, versions, onSave, onDismiss }: {
  server: ExternalServer
  versions: readonly string[]
  onSave(name: string, version: string | null): Promise<IpcResult<unknown>>
  onDismiss(): void
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(server.name)
  const [version, setVersion] = useState(server.pinned ? server.version : null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<PublicError>()
  // A chosen version stays selectable when the list of versions could not be loaded.
  const options = version !== null && !versions.includes(version) ? [version, ...versions] : versions

  async function save() {
    setPending(true)
    setError(undefined)
    const result = await invoke(() => onSave(name.trim(), version))
    setPending(false)
    if (result.ok) onDismiss()
    else setError(result.error)
  }

  return (
    <Overlay aria-labelledby={id} initialFocus={input} className="w-[400px]" onDismiss={() => { if (!pending) onDismiss() }}>
      <form className="space-y-4 p-5" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <div>
          <h2 id={id} className="text-xl font-semibold">{t('friends.edit')}</h2>
          <p className="font-mono text-[13px] wrap-anywhere text-text-soft">{server.address}</p>
        </div>
        <div className="grid grid-cols-[6rem_1fr] items-center gap-3 text-sm">
          <label htmlFor={`${id}-name`}>{t('friends.name')}</label>
          <Input ref={input} id={`${id}-name`} value={name} maxLength={SERVER_NAME_MAX} onChange={(event) => setName(event.currentTarget.value)} />
          <label htmlFor={`${id}-version`}>{t('friends.version')}</label>
          <select id={`${id}-version`} className="ui-input" value={version ?? ''} onChange={(event) => setVersion(event.currentTarget.value || null)}>
            <option value="">{server.autoVersion ? t('external.autoKnown', { version: server.autoVersion }) : t('external.auto')}</option>
            {options.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        <ErrorLine error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onDismiss} disabled={pending}>{t('friends.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={pending || !name.trim()}>{t('friends.save')}</Button>
        </div>
      </form>
    </Overlay>
  )
}

/** The tab «Внешние»: third-party servers. They are asked for their status only while this tab is on screen. */
export function ExternalServers({ bridge, state, versions, locked, onLaunch }: {
  bridge: LauncherBridge
  state: ExternalServersState | undefined
  versions: readonly string[]
  /** The game is busy: no new launch. */
  locked: boolean
  onLaunch(action: () => Promise<IpcResult<void>>): void
}) {
  const [editing, setEditing] = useState<ExternalServer>()
  const [removing, setRemoving] = useState<ExternalServer>()
  const [error, setError] = useState<PublicError>()
  useEffect(() => startPolling(() => invoke(() => bridge.external.refresh(false)), documentPollerEnv(), EXTERNAL_STATUS_INTERVAL_MS), [bridge])

  async function remove(server: ExternalServer) {
    setRemoving(undefined)
    setError(undefined)
    const result = await invoke(() => bridge.external.remove(server.address))
    if (!result.ok) setError(result.error)
  }

  return (
    <>
      {state?.failed && <p role="alert" className="pb-1 text-[13px] text-accent-2">{t('external.fileFailed')}</p>}
      {(!state || state.loading) && (
        <span role="status">
          <StatusIcon icon={LoaderCircle} spin tone="busy" size={20} label={t('servers.loading')} />
        </span>
      )}
      {state && state.servers.length > 0 && (
        <ul>
          {state.servers.map((server) => (
            <Row
              key={server.address}
              server={server}
              locked={locked}
              onPlay={() => onLaunch(() => bridge.external.play(server.address))}
              onEdit={() => setEditing(server)}
              onRemove={() => setRemoving(server)}
            />
          ))}
        </ul>
      )}
      {state && !state.loading && !state.failed && state.servers.length === 0 && <p className="py-2 text-sm text-text-soft">{t('external.empty')}</p>}
      <ErrorLine error={error} />
      <AddField label={t('external.address')} placeholder="play.example.com" addLabel={t('friends.add')} onAdd={(address) => bridge.external.add(address)} />
      {editing && (
        <EditDialog
          server={editing}
          versions={versions}
          onSave={(name, version) => bridge.external.update(editing.address, name, version)}
          onDismiss={() => setEditing(undefined)}
        />
      )}
      {removing && (
        <Overlay aria-label={t('friends.delete')} className="w-[380px]" onDismiss={() => setRemoving(undefined)}>
          <div className="space-y-4 p-5">
            <p className="wrap-anywhere">{t('external.removeConfirm', { name: removing.name })}</p>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setRemoving(undefined)}>{t('friends.cancel')}</Button>
              <Button variant="danger" onClick={() => void remove(removing)}>{t('friends.delete')}</Button>
            </div>
          </div>
        </Overlay>
      )}
    </>
  )
}
