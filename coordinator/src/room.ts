import {
  HOST_STALE_MS, MAX_GUESTS, MAX_SIGNAL_BYTES, NICKNAME_RE, SERVER_TYPES, TICKET_TTL_MS,
} from '../../src/shared/p2pProtocol'
import type {
  CoordinatorError, CreateRoomRequest, FromGuest, FromHost, RoomInfo, ServerType, SignalData, TicketRequest, TicketResponse, ToGuest, ToHost,
} from '../../src/shared/p2pProtocol'

/** What the Durable Object stores about a room. The host token itself is never stored, only its hash. */
export interface RoomMeta {
  code: string
  name: string
  version: string
  type: ServerType
  hostNickname: string
  hostTokenHash: string
  createdAt: number
}

interface StoredTicket {
  nickname: string
  verified: boolean
  expiresAt: number
}

export type SocketMeta =
  | { role: 'host'; openedAt: number }
  | { role: 'guest'; peer: string; nickname: string; verified: boolean; openedAt: number }

export interface RoomSocket {
  send(text: string): void
  close(code: number, reason: string): void
}

export interface LiveSocket {
  ws: RoomSocket
  meta: SocketMeta
  /** Epoch ms of the last keep-alive ping answered by the auto-response, if any. */
  lastPing: number | null
}

/** Everything the room logic needs from the Cloudflare runtime; faked in tests. */
export interface RoomEnv {
  storage: {
    get<T>(key: string): Promise<T | undefined>
    put(key: string, value: unknown): Promise<void>
    delete(key: string): Promise<boolean>
    deleteAll(): Promise<void>
  }
  sockets(): LiveSocket[]
  now(): number
  randomToken(): string
  sha256(text: string): Promise<string>
  /** Asks the MC World site who owns this access token: the account's nickname, or null when the token is not valid. */
  verifyAccount(token: string): Promise<string | null>
}

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: CoordinatorError }
const fail = (status: number, error: CoordinatorError): { ok: false; status: number; error: CoordinatorError } => ({ ok: false, status, error })
const ok = <T>(value: T): Result<T> => ({ ok: true, value })

const META = 'meta'
const ticketKey = (hash: string) => `ticket:${hash}`
const claimKey = (nickname: string) => `claim:${nickname.toLowerCase()}`

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

function validSignal(data: unknown): data is SignalData {
  if (!data || typeof data !== 'object') return false
  const d = data as Record<string, unknown>
  if ('sdp' in d) {
    const sdp = d['sdp'] as Record<string, unknown> | null
    return !!sdp && (sdp['type'] === 'offer' || sdp['type'] === 'answer') && isText(sdp['sdp'], MAX_SIGNAL_BYTES)
  }
  if ('candidate' in d) {
    const c = d['candidate'] as Record<string, unknown> | null
    return c === null || (typeof c === 'object' && typeof c['candidate'] === 'string' && (c['candidate'] as string).length <= 1024)
  }
  return false
}

/**
 * One room = one hosted Minecraft server. Pure logic over `RoomEnv` so it can be tested without the Workers runtime
 * (coordinator/src/index.ts is the thin glue).
 */
export class RoomCore {
  constructor(private readonly env: RoomEnv) {}

  meta(): Promise<RoomMeta | undefined> {
    return this.env.storage.get<RoomMeta>(META)
  }

  private host(): LiveSocket | undefined {
    return this.env.sockets().find((s) => s.meta.role === 'host')
  }

  private guests(): (LiveSocket & { meta: Extract<SocketMeta, { role: 'guest' }> })[] {
    return this.env.sockets().filter((s): s is LiveSocket & { meta: Extract<SocketMeta, { role: 'guest' }> } => s.meta.role === 'guest')
  }

  hostOnline(): boolean {
    const host = this.host()
    if (!host) return false
    const seen = Math.max(host.meta.openedAt, host.lastPing ?? 0)
    return this.env.now() - seen < HOST_STALE_MS
  }

  async create(code: string, raw: unknown): Promise<Result<{ code: string; hostToken: string }>> {
    const req = raw as Partial<CreateRoomRequest> | null
    if (!req || !isText(req.name, 64) || !isText(req.version, 64) || !SERVER_TYPES.includes(req.type as ServerType) ||
      !isText(req.hostNickname, 16) || !NICKNAME_RE.test(req.hostNickname)) return fail(400, 'bad_request')
    if (await this.meta()) return fail(409, 'exists')
    const hostToken = this.env.randomToken()
    const meta: RoomMeta = {
      code, name: req.name, version: req.version, type: req.type as ServerType, hostNickname: req.hostNickname,
      hostTokenHash: await this.env.sha256(hostToken), createdAt: this.env.now(),
    }
    await this.env.storage.put(META, meta)
    // Nobody may join as the host: the host is the one player the server may trust with more rights.
    await this.env.storage.put(claimKey(req.hostNickname), true)
    return ok({ code, hostToken })
  }

  async info(): Promise<Result<RoomInfo>> {
    const meta = await this.meta()
    if (!meta) return fail(404, 'not_found')
    return ok({ code: meta.code, name: meta.name, version: meta.version, type: meta.type, hostNickname: meta.hostNickname, online: this.hostOnline() })
  }

  async checkHost(token: string | null): Promise<Result<RoomMeta>> {
    const meta = await this.meta()
    if (!meta) return fail(404, 'not_found')
    if (!token || (await this.env.sha256(token)) !== meta.hostTokenHash) return fail(401, 'unauthorized')
    return ok(meta)
  }

  /**
   * A one-time ticket for one player of this room. With an MC World token the site decides the nickname and the name becomes
   * claimed: from then on only a verified ticket can use it in this room. Without one, any free name is accepted (prototype).
   */
  async ticket(raw: unknown): Promise<Result<TicketResponse>> {
    const meta = await this.meta()
    if (!meta) return fail(404, 'not_found')
    if (!this.hostOnline()) return fail(409, 'host_offline')
    if (this.guests().length >= MAX_GUESTS) return fail(409, 'room_full')
    const req = raw as Partial<TicketRequest> | null
    if (!req || typeof req !== 'object') return fail(400, 'bad_request')
    let nickname: string
    let verified = false
    if (req.mcworldToken !== undefined) {
      if (!isText(req.mcworldToken, 8192)) return fail(400, 'bad_request')
      const name = await this.env.verifyAccount(req.mcworldToken).catch(() => null)
      if (!name || !NICKNAME_RE.test(name)) return fail(401, 'account_invalid')
      nickname = name
      verified = true
    } else {
      if (!isText(req.nickname, 16) || !NICKNAME_RE.test(req.nickname)) return fail(400, 'bad_request')
      nickname = req.nickname
    }
    const claimed = await this.env.storage.get<boolean>(claimKey(nickname))
    const isHostName = nickname.toLowerCase() === meta.hostNickname.toLowerCase()
    if (isHostName || (claimed && !verified)) return fail(403, 'name_taken')
    if (this.guests().some((g) => g.meta.nickname.toLowerCase() === nickname.toLowerCase())) return fail(403, 'name_taken')
    if (verified && !claimed) await this.env.storage.put(claimKey(nickname), true)
    const ticket = this.env.randomToken()
    await this.env.storage.put(ticketKey(await this.env.sha256(ticket)), { nickname, verified, expiresAt: this.env.now() + TICKET_TTL_MS } satisfies StoredTicket)
    return ok({ ticket, nickname, verified })
  }

  /** Burns the ticket (valid or not) and returns the guest's identity for its socket. */
  async redeem(ticket: string | null): Promise<Result<Extract<SocketMeta, { role: 'guest' }>>> {
    if (!(await this.meta())) return fail(404, 'not_found')
    if (!ticket || ticket.length > 128) return fail(401, 'unauthorized')
    const key = ticketKey(await this.env.sha256(ticket))
    const stored = await this.env.storage.get<StoredTicket>(key)
    if (!stored) return fail(401, 'unauthorized')
    await this.env.storage.delete(key)
    if (stored.expiresAt < this.env.now()) return fail(401, 'unauthorized')
    if (!this.hostOnline()) return fail(409, 'host_offline')
    return ok({ role: 'guest', peer: this.env.randomToken().slice(0, 12), nickname: stored.nickname, verified: stored.verified, openedAt: this.env.now() })
  }

  /** A newly accepted socket. A second host connection replaces the first (the launcher reconnected). */
  opened(ws: RoomSocket, meta: SocketMeta): void {
    if (meta.role === 'host') {
      for (const s of this.env.sockets()) if (s.meta.role === 'host' && s.ws !== ws) s.ws.close(4000, 'replaced')
      return
    }
    send(ws, { t: 'welcome', peer: meta.peer } satisfies ToGuest)
    const host = this.host()
    if (host) send(host.ws, { t: 'join', peer: meta.peer, nickname: meta.nickname, verified: meta.verified } satisfies ToHost)
  }

  message(ws: RoomSocket, meta: SocketMeta, text: string): void {
    if (text.length > MAX_SIGNAL_BYTES + 512) return ws.close(1009, 'too big')
    let msg: unknown
    try {
      msg = JSON.parse(text)
    } catch {
      return ws.close(1003, 'bad json')
    }
    if (meta.role === 'host') {
      const m = msg as Partial<FromHost>
      const guest = this.guests().find((g) => g.meta.peer === m.peer)
      if (!guest) return
      if (m.t === 'kick') return guest.ws.close(4003, 'kicked')
      if (m.t === 'signal' && validSignal(m.data)) send(guest.ws, { t: 'signal', data: m.data } satisfies ToGuest)
      return
    }
    const m = msg as Partial<FromGuest>
    const host = this.host()
    if (host && m.t === 'signal' && validSignal(m.data)) send(host.ws, { t: 'signal', peer: meta.peer, data: m.data } satisfies ToHost)
  }

  closed(meta: SocketMeta): void {
    if (meta.role === 'host') {
      // Only when no newer host connection took over.
      if (!this.host()) for (const g of this.guests()) { send(g.ws, { t: 'host-left' } satisfies ToGuest); g.ws.close(4001, 'host left') }
      return
    }
    const host = this.host()
    if (host) send(host.ws, { t: 'leave', peer: meta.peer } satisfies ToHost)
  }

  async remove(token: string | null): Promise<Result<null>> {
    const check = await this.checkHost(token)
    if (!check.ok) return check
    for (const s of this.env.sockets()) s.ws.close(4004, 'room deleted')
    await this.env.storage.deleteAll()
    return ok(null)
  }
}

function send(ws: RoomSocket, msg: ToHost | ToGuest): void {
  try {
    ws.send(JSON.stringify(msg))
  } catch {
    // the socket is already closing
  }
}
