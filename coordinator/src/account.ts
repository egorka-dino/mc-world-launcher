import {
  LINK_ACTION_KINDS, LINK_ERRORS, LINK_ID_RE, LINK_KEEP_MS, LINK_MAX_AGE_MS, LINK_MAX_MESSAGE, LINK_MAX_SERVERS, LINK_MAX_TTL_MS, LINK_MAX_WAITING,
  LINK_MIN_TTL_MS, LINK_RUN_MS, LINK_STALE_MS, LINK_TICKET_TTL_MS,
} from '../../src/shared/linkProtocol'
import type { AccountServer, LinkActionKind, LinkActionState, LinkError, LinkResult, LinkServer, LinkServerStatus, NewLinkAction, ToLauncher } from '../../src/shared/linkProtocol'
import type { RoomSocket } from './room'

/** A launcher nobody opened for this long is forgotten together with its servers. */
export const DEVICE_TTL_MS = 30 * 24 * 3600 * 1000

export interface LinkSocketMeta { role: 'launcher'; device: string; account: string; openedAt: number }
export interface LinkSocket { ws: RoomSocket; meta: LinkSocketMeta; lastPing: number | null }

interface StoredTicket { device: string; expiresAt: number }
interface StoredDevice { servers: LinkServer[]; seenAt: number }
interface StoredAction {
  id: string
  serverId: string
  device: string
  action: NewLinkAction['action']
  createdAt: number
  expiresAt: number
  sent: boolean
  startedAt?: number
  result?: LinkResult
}

/** What the logic needs from the Cloudflare runtime; faked in tests. */
export interface AccountEnv {
  storage: {
    get<T>(key: string): Promise<T | undefined>
    put(key: string, value: unknown): Promise<void>
    delete(key: string): Promise<boolean>
    list<T>(options: { prefix: string }): Promise<Map<string, T>>
  }
  sockets(): LinkSocket[]
  now(): number
  randomToken(): string
  sha256(text: string): Promise<string>
}

export type AccountError = 'bad_request' | 'unauthorized' | 'not_found' | 'exists' | 'too_many'
export type AccountResult<T> = { ok: true; value: T } | { ok: false; status: number; error: AccountError }
const fail = (status: number, error: AccountError): { ok: false; status: number; error: AccountError } => ({ ok: false, status, error })
const ok = <T>(value: T): AccountResult<T> => ({ ok: true, value })

const ticketKey = (hash: string) => `ticket:${hash}`
const deviceKey = (id: string) => `device:${id}`
const actionKey = (id: string) => `action:${id}`
const STATUSES: readonly LinkServerStatus[] = ['stopped', 'starting', 'running', 'stopping', 'error']
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const isId = (v: unknown): v is string => typeof v === 'string' && LINK_ID_RE.test(v)

function readServers(raw: unknown): LinkServer[] | null {
  if (!Array.isArray(raw) || raw.length > LINK_MAX_SERVERS) return null
  const servers: LinkServer[] = []
  for (const item of raw as Partial<LinkServer>[]) {
    if (!item || !isId(item.id) || !isText(item.name, 64) || !isText(item.version, 32) || !isText(item.type, 32) || !STATUSES.includes(item.status as LinkServerStatus) ||
      !Array.isArray(item.players) || item.players.length > 100 || !item.players.every((p) => isText(p, 16)) || typeof item.maxPlayers !== 'number' ||
      (item.features !== undefined && !(Array.isArray(item.features) && item.features.length <= 16 && item.features.every((f) => isText(f, 32))))) return null
    servers.push({ id: item.id, name: item.name, version: item.version, type: item.type, features: [...(item.features ?? [])], status: item.status as LinkServerStatus, players: [...item.players], maxPlayers: item.maxPlayers })
  }
  return servers
}

function readResult(raw: unknown): LinkResult | null {
  const r = raw as { ok?: unknown; value?: unknown; error?: unknown; message?: unknown } | null
  if (r?.ok === true && r.value && typeof r.value === 'object' && !Array.isArray(r.value)) return { ok: true, value: r.value as Record<string, unknown> }
  if (r?.ok === false && LINK_ERRORS.includes(r.error as LinkError)) return { ok: false, error: r.error as LinkError, ...(isText(r.message, 2000) ? { message: r.message } : {}) }
  return null
}

/**
 * One MC World account: its launchers (normally one computer), the servers they told about, and the actions the site left for them.
 * An action belongs to one server and one launcher, lives at most five minutes and has one result. Pure logic over `AccountEnv`.
 */
export class AccountCore {
  private readonly waiters = new Map<string, Set<() => void>>()
  constructor(private readonly env: AccountEnv) {}

  /** A one-time pass for the launcher's socket. The caller has already asked the site who the launcher is. */
  async ticket(device: unknown): Promise<AccountResult<{ ticket: string }>> {
    if (!isId(device)) return fail(400, 'bad_request')
    const ticket = this.env.randomToken()
    await this.env.storage.put(ticketKey(await this.env.sha256(ticket)), { device, expiresAt: this.env.now() + LINK_TICKET_TTL_MS } satisfies StoredTicket)
    return ok({ ticket })
  }

  /** Burns the ticket, valid or not. */
  async redeem(ticket: string | null): Promise<AccountResult<{ device: string }>> {
    if (!ticket || ticket.length > 128) return fail(401, 'unauthorized')
    const key = ticketKey(await this.env.sha256(ticket))
    const stored = await this.env.storage.get<StoredTicket>(key)
    if (stored) await this.env.storage.delete(key)
    return stored && stored.expiresAt >= this.env.now() ? ok({ device: stored.device }) : fail(401, 'unauthorized')
  }

  private live(device: string): LinkSocket | undefined {
    const now = this.env.now()
    return this.env.sockets().find((s) => s.meta.device === device && now - s.meta.openedAt < LINK_MAX_AGE_MS && now - Math.max(s.meta.openedAt, s.lastPing ?? 0) < LINK_STALE_MS)
  }

  /** A new socket of a launcher replaces its old one and gets the actions the old one may have lost. */
  async opened(ws: RoomSocket, meta: LinkSocketMeta): Promise<void> {
    for (const s of this.env.sockets()) if (s.meta.device === meta.device && s.ws !== ws) s.ws.close(4000, 'replaced')
    send(ws, { t: 'welcome', now: this.env.now(), account: meta.account })
    for (const action of (await this.actions()).values()) if (action.device === meta.device && !action.result) await this.deliver(ws, action)
  }

  private async deliver(ws: RoomSocket, action: StoredAction): Promise<void> {
    await this.env.storage.put(actionKey(action.id), { ...action, sent: true } satisfies StoredAction)
    send(ws, { t: 'action', id: action.id, serverId: action.serverId, expiresAt: action.expiresAt, action: action.action as { kind: LinkActionKind } })
  }

  async message(ws: RoomSocket, meta: LinkSocketMeta, text: string): Promise<void> {
    if (text.length > LINK_MAX_MESSAGE) return ws.close(1009, 'too big')
    if (this.env.now() - meta.openedAt > LINK_MAX_AGE_MS) return ws.close(4002, 'sign in again')
    let msg: { t?: unknown; servers?: unknown; id?: unknown; result?: unknown }
    try {
      msg = JSON.parse(text) as typeof msg
    } catch {
      return ws.close(1003, 'bad json')
    }
    if (msg.t === 'servers') {
      const servers = readServers(msg.servers)
      if (servers) await this.env.storage.put(deviceKey(meta.device), { servers, seenAt: this.env.now() } satisfies StoredDevice)
      return
    }
    if ((msg.t === 'result' || msg.t === 'started') && isId(msg.id)) {
      const action = await this.env.storage.get<StoredAction>(actionKey(msg.id))
      if (msg.t === 'started') {
        if (action && action.device === meta.device && !action.result && !action.startedAt) await this.env.storage.put(actionKey(action.id), { ...action, startedAt: this.env.now() } satisfies StoredAction)
        return
      }
      const result = readResult(msg.result)
      // The first result stays: a repeated delivery cannot change what the site was told.
      if (action && action.device === meta.device && !action.result && result) {
        await this.env.storage.put(actionKey(action.id), { ...action, result } satisfies StoredAction)
        this.wake(action.id)
      }
    }
  }

  async closed(meta: LinkSocketMeta): Promise<void> {
    const device = await this.env.storage.get<StoredDevice>(deviceKey(meta.device))
    if (device) await this.env.storage.put(deviceKey(meta.device), { ...device, seenAt: this.env.now() } satisfies StoredDevice)
  }

  async servers(): Promise<{ servers: AccountServer[] }> {
    const found = new Map<string, AccountServer>()
    for (const [key, device] of await this.devices()) {
      const online = this.live(key.slice('device:'.length)) !== undefined
      for (const server of device.servers) {
        // The same server known to two launchers (a copied folder): the one that is here now counts.
        if (online || !found.has(server.id)) found.set(server.id, online ? server : { ...server, status: 'offline', players: [] })
      }
    }
    return { servers: [...found.values()] }
  }

  private devices() { return this.env.storage.list<StoredDevice>({ prefix: 'device:' }) }
  private actions() { return this.env.storage.list<StoredAction>({ prefix: 'action:' }) }

  /** The site asks for one action. Asking again with the same id gives the state of the first one and performs nothing. */
  async act(raw: unknown): Promise<AccountResult<LinkActionState>> {
    const req = raw as Partial<NewLinkAction> | null
    if (!req || !isId(req.id) || !isId(req.serverId) || typeof req.ttlMs !== 'number' || !(req.ttlMs >= LINK_MIN_TTL_MS && req.ttlMs <= LINK_MAX_TTL_MS) ||
      !req.action || typeof req.action !== 'object' || !LINK_ACTION_KINDS.includes(req.action.kind as LinkActionKind) || JSON.stringify(req.action).length > LINK_MAX_MESSAGE - 1024) return fail(400, 'bad_request')
    await this.cleanup()
    const known = await this.env.storage.get<StoredAction>(actionKey(req.id))
    if (known) return known.serverId === req.serverId && JSON.stringify(known.action) === JSON.stringify(req.action) ? ok(this.view(known)) : fail(409, 'exists')
    const owners = [...await this.devices()].filter(([, d]) => d.servers.some((s) => s.id === req.serverId)).map(([key]) => key.slice('device:'.length))
    // Another account's server is as unknown here as one that never was.
    if (!owners.length) return fail(404, 'not_found')
    const device = owners.find((id) => this.live(id))
    const now = this.env.now()
    if (!device) return ok({ id: req.id, state: 'done', result: { ok: false, error: 'LAUNCHER_OFFLINE' } })
    if ([...(await this.actions()).values()].filter((a) => this.view(a).state !== 'done').length >= LINK_MAX_WAITING) return fail(429, 'too_many')
    const action: StoredAction = { id: req.id, serverId: req.serverId, device, action: req.action as NewLinkAction['action'], createdAt: now, expiresAt: now + req.ttlMs, sent: false }
    await this.env.storage.put(actionKey(action.id), action)
    const socket = this.live(device)
    if (socket) await this.deliver(socket.ws, action)
    return ok(this.view((await this.env.storage.get<StoredAction>(actionKey(action.id)))!))
  }

  private view(a: StoredAction): LinkActionState {
    if (a.result) return { id: a.id, state: 'done', result: a.result }
    if (a.startedAt) {
      if (this.env.now() > a.startedAt + LINK_RUN_MS) return { id: a.id, state: 'done', result: { ok: false, error: 'INTERRUPTED' } }
    } else if (this.env.now() > a.expiresAt) return { id: a.id, state: 'done', result: { ok: false, error: this.live(a.device) ? 'EXPIRED' : 'LAUNCHER_OFFLINE' } }
    return { id: a.id, state: a.sent ? 'sent' : 'waiting' }
  }

  async state(id: string): Promise<AccountResult<LinkActionState>> {
    const action = isId(id) ? await this.env.storage.get<StoredAction>(actionKey(id)) : undefined
    return action ? ok(this.view(action)) : fail(404, 'not_found')
  }

  /** Waits for the result up to `ms`, so the site does not have to ask every second. */
  async wait(id: string, ms: number): Promise<AccountResult<LinkActionState>> {
    const first = await this.state(id)
    if (!first.ok || first.value.state === 'done' || ms <= 0) return first
    await new Promise<void>((resolve) => {
      const waiting = this.waiters.get(id) ?? new Set()
      const done = () => { clearTimeout(timer); waiting.delete(done); if (!waiting.size) this.waiters.delete(id); resolve() }
      const timer = setTimeout(done, ms)
      waiting.add(done)
      this.waiters.set(id, waiting)
    })
    return this.state(id)
  }

  private wake(id: string): void { for (const done of [...(this.waiters.get(id) ?? [])]) done() }

  /** Forgets old passes, finished actions and launchers nobody opens any more. Returns when there will be something to forget again; null — nothing is left. */
  async cleanup(): Promise<number | null> {
    const now = this.env.now()
    let next = Infinity
    const keep = async (key: string, until: number) => { if (now > until) await this.env.storage.delete(key); else next = Math.min(next, until + 1) }
    for (const [key, t] of await this.env.storage.list<StoredTicket>({ prefix: 'ticket:' })) await keep(key, t.expiresAt)
    for (const [key, a] of await this.actions()) await keep(key, Math.max(a.expiresAt, a.startedAt ? a.startedAt + LINK_RUN_MS : 0) + LINK_KEEP_MS)
    for (const [key, d] of await this.devices()) await keep(key, (this.live(key.slice('device:'.length)) ? now : d.seenAt) + DEVICE_TTL_MS)
    return next === Infinity ? null : next
  }
}

function send(ws: RoomSocket, msg: ToLauncher): void {
  try {
    ws.send(JSON.stringify(msg))
  } catch {
    // the socket is already closing; the action is delivered again to the next one
  }
}
