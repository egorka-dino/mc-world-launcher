/**
 * MC World friends coordinator: a free Cloudflare Worker with one SQLite-backed Durable Object per room. It introduces a host
 * launcher and its friends' launchers so they can open a direct WebRTC connection; it never carries game traffic.
 * Hibernatable WebSockets keep idle rooms free: the host's keep-alive pings are answered without waking the object.
 */
import { CODE_ALPHABET, CODE_LENGTH, PING, PONG, PROTOCOL_VERSION, normalizeInviteCode } from '../../src/shared/p2pProtocol'
import { RoomCore } from './room'
import type { LiveSocket, Result, RoomEnv, SocketMeta } from './room'
import { invitePage, joinPage } from './joinPage'
import { readJoinPage } from '../../src/shared/joinLinks'
import { LINK_ACCOUNT_RE } from '../../src/shared/linkProtocol'
import { AccountCore } from './account'
import type { AccountEnv, AccountResult, LinkSocket, LinkSocketMeta } from './account'

// Minimal Cloudflare runtime types (no @cloudflare/workers-types dependency in the launcher repo).
interface CfWebSocket {
  readyState: number
  send(text: string): void
  close(code?: number, reason?: string): void
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
}
interface DurableObjectState {
  storage: RoomEnv['storage'] & Pick<AccountEnv['storage'], 'list'> & { setAlarm(at: number): Promise<void> }
  acceptWebSocket(ws: CfWebSocket, tags?: string[]): void
  getWebSockets(tag?: string): CfWebSocket[]
  setWebSocketAutoResponse(pair: unknown): void
  getWebSocketAutoResponseTimestamp(ws: CfWebSocket): Date | null
}
interface DurableObjectStub { fetch(req: Request): Promise<Response> }
interface DurableObjectNamespace { idFromName(name: string): unknown; get(id: unknown): DurableObjectStub }
interface Env {
  ROOMS: DurableObjectNamespace
  ACCOUNTS: DurableObjectNamespace
  SITE_ORIGIN?: string
  /** Shared with the site only (`wrangler secret put LAUNCHER_LINK_SECRET`). Without it nobody can leave actions. */
  LAUNCHER_LINK_SECRET?: string
}
declare const WebSocketPair: { new (): { 0: CfWebSocket; 1: CfWebSocket } }
declare const WebSocketRequestResponsePair: { new (request: string, response: string): unknown }

const SITE = 'https://mc-world.egorka.fun'
const ROOM_TTL_MS = 30 * 24 * 3600 * 1000

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
const html = (body: string, scripts = ''): Response => new Response(body, {
  headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; ${scripts}style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`,
  },
})
const reply = <T>(r: Result<T> | AccountResult<T>): Response => (r.ok ? json(r.value ?? {}) : json({ error: r.error }, r.status))

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH))
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function readJson(req: Request, limit = 16_384): Promise<unknown> {
  const text = await req.text()
  if (text.length > limit) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    const parts = url.pathname.split('/').filter(Boolean)
    if (url.pathname === '/' || url.pathname === '/v1') return json({ service: 'mcwl-coordinator', protocol: PROTOCOL_VERSION })
    const link = readJoinPage(url)
    if (link) {
      const nonce = randomToken()
      return html(joinPage(link, nonce), `script-src 'nonce-${nonce}'; `)
    }
    if (parts[0] === 'j' && parts.length === 2) {
      const code = normalizeInviteCode(parts[1] ?? '')
      return code ? html(invitePage(code)) : new Response('Not found', { status: 404 })
    }
    if (parts[0] === 'v1' && parts[1] === 'link') return launcherLink(req, env, url, parts)
    if (parts[0] === 'v1' && parts[1] === 'accounts') return siteLink(req, env, url, parts)
    if (parts[0] !== 'v1' || parts[1] !== 'rooms') return json({ error: 'not_found' }, 404)
    const room = (code: string) => env.ROOMS.get(env.ROOMS.idFromName(code))
    if (parts.length === 2 && req.method === 'POST') {
      const body = await readJson(req)
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = randomCode()
        const res = await room(code).fetch(new Request(`https://room/create?code=${code}`, { method: 'POST', body: JSON.stringify(body) }))
        if (res.status !== 409) return res
      }
      return json({ error: 'exists' }, 503)
    }
    const code = normalizeInviteCode(parts[2] ?? '')
    if (!code) return json({ error: 'not_found' }, 404)
    const action = parts[3] ?? 'info'
    if (parts.length > 4 || !['info', 'tickets', 'host', 'guest'].includes(action)) return json({ error: 'not_found' }, 404)
    return room(code).fetch(new Request(`https://room/${action}?${url.searchParams.toString()}`, req))
  },
}

const account = (env: Env, id: string) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName(id))

/** The launcher's side: `POST /v1/link/tickets` with its MC World token, then the socket with the one-time ticket. */
async function launcherLink(req: Request, env: Env, url: URL, parts: string[]): Promise<Response> {
  if (parts.length === 3 && parts[2] === 'tickets' && req.method === 'POST') {
    const token = bearer(req)
    if (!token || token.length > 8192) return json({ error: 'unauthorized' }, 401)
    // The site says whose token it is; the launcher cannot name an account itself.
    const res = await fetch(`${env.SITE_ORIGIN ?? SITE}/api/launcher/link`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } }).catch(() => null)
    const said = (await res?.json().catch(() => null)) as { account?: unknown; error?: unknown } | null | undefined
    // The launcher drops the sign-in after this answer, so it must be the site's own: a guard in front of it also says 401 and 403.
    if (res?.status === 401 && said?.error === 'invalid_token') return json({ error: 'account_invalid' }, 401)
    const id = res?.ok ? said?.account : null
    if (typeof id !== 'string' || !LINK_ACCOUNT_RE.test(id)) return json({ error: 'unavailable' }, 503)
    const made = await account(env, id).fetch(new Request('https://account/ticket', { method: 'POST', body: JSON.stringify(await readJson(req)) }))
    if (!made.ok) return made
    return json({ ticket: `${id}.${((await made.json()) as { ticket: string }).ticket}` })
  }
  if (parts.length === 3 && parts[2] === 'socket' && req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
    const [id = '', ticket = ''] = (url.searchParams.get('ticket') ?? '').split('.')
    if (!LINK_ACCOUNT_RE.test(id)) return json({ error: 'unauthorized' }, 401)
    return account(env, id).fetch(new Request(`https://account/socket?account=${id}&ticket=${encodeURIComponent(ticket)}`, req))
  }
  return json({ error: 'not_found' }, 404)
}

/** The site's side. Only the site knows the secret, and it takes the account from the signed-in session. */
async function siteLink(req: Request, env: Env, url: URL, parts: string[]): Promise<Response> {
  if (!env.LAUNCHER_LINK_SECRET || !(await sameSecret(bearer(req), env.LAUNCHER_LINK_SECRET))) return json({ error: 'unauthorized' }, 401)
  const [, , id = '', what, action] = parts
  if (!LINK_ACCOUNT_RE.test(id)) return json({ error: 'not_found' }, 404)
  if (parts.length === 4 && what === 'servers' && req.method === 'GET') return account(env, id).fetch(new Request('https://account/servers'))
  if (parts.length === 4 && what === 'actions' && req.method === 'POST') return account(env, id).fetch(new Request('https://account/act', { method: 'POST', body: JSON.stringify(await readJson(req, 70_000)) }))
  if (parts.length === 5 && what === 'actions' && req.method === 'GET') return account(env, id).fetch(new Request(`https://account/state?id=${encodeURIComponent(action ?? '')}&wait=${Number(url.searchParams.get('wait')) || 0}`))
  return json({ error: 'not_found' }, 404)
}

/** Compares digests, so the time says nothing about the secret. */
async function sameSecret(given: string | null, secret: string): Promise<boolean> {
  return given !== null && (await sha256(given)) === (await sha256(secret))
}

/** One MC World account: its launchers, their servers and the actions of the site. */
export class Account {
  private readonly core: AccountCore

  constructor(private readonly state: DurableObjectState) {
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG))
    this.core = new AccountCore({
      storage: state.storage,
      now: () => Date.now(),
      randomToken,
      sha256,
      sockets: () => state.getWebSockets().filter((ws) => ws.readyState === 1).map((ws): LinkSocket => ({
        ws, meta: ws.deserializeAttachment() as LinkSocketMeta, lastPing: state.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null,
      })),
    })
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname === '/ticket') {
      const made = await this.core.ticket(((await readJson(req)) as { device?: unknown } | null)?.device)
      await this.tidyLater()
      return reply(made)
    }
    if (url.pathname === '/servers') return json(await this.core.servers())
    if (url.pathname === '/act') {
      const taken = await this.core.act(await readJson(req, 70_000))
      await this.tidyLater()
      return reply(taken)
    }
    if (url.pathname === '/state') return reply(await this.core.wait(url.searchParams.get('id') ?? '', Math.min(25_000, Math.max(0, Number(url.searchParams.get('wait'))))))
    if (url.pathname === '/socket') {
      const r = await this.core.redeem(url.searchParams.get('ticket'))
      if (!r.ok) return reply(r)
      const meta: LinkSocketMeta = { role: 'launcher', device: r.value.device, account: url.searchParams.get('account') ?? '', openedAt: Date.now() }
      const pair = new WebSocketPair()
      this.state.acceptWebSocket(pair[1], [meta.role])
      pair[1].serializeAttachment(meta)
      await this.core.opened(pair[1], meta)
      return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit)
    }
    return json({ error: 'not_found' }, 404)
  }

  async webSocketMessage(ws: CfWebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return ws.close(1003, 'text only')
    await this.core.message(ws, ws.deserializeAttachment() as LinkSocketMeta, message)
  }

  async webSocketClose(ws: CfWebSocket): Promise<void> {
    await this.core.closed(ws.deserializeAttachment() as LinkSocketMeta)
  }

  async alarm(): Promise<void> {
    if (!(await this.tidyLater())) await this.state.storage.deleteAll()
  }

  /** Forgets what is over and comes back when the next thing will be: a command of a child does not lie here for a month. */
  private async tidyLater(): Promise<boolean> {
    const next = await this.core.cleanup()
    if (next !== null) await this.state.storage.setAlarm(Math.max(next, Date.now() + 1000))
    return next !== null
  }
}

/** One room. Storage: the room's metadata, nickname claims and unexpired tickets. */
export class Room {
  private readonly core: RoomCore

  constructor(private readonly state: DurableObjectState, env: Env) {
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG))
    const site = env.SITE_ORIGIN ?? SITE
    this.core = new RoomCore({
      storage: state.storage,
      now: () => Date.now(),
      randomToken,
      sha256,
      sockets: () => state.getWebSockets().filter((ws) => ws.readyState === 1).map((ws): LiveSocket => ({
        ws,
        meta: ws.deserializeAttachment() as SocketMeta,
        lastPing: state.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null,
      })),
      verifyAccount: async (token) => {
        const res = await fetch(`${site}/api/launcher/me`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } })
        if (!res.ok) return null
        const body = (await res.json()) as { nickname?: unknown }
        return typeof body.nickname === 'string' ? body.nickname : null
      },
    })
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const action = url.pathname.slice(1)
    if (action === 'create' && req.method === 'POST') {
      const r = await this.core.create(url.searchParams.get('code') ?? '', await readJson(req))
      if (r.ok) await this.state.storage.setAlarm(Date.now() + ROOM_TTL_MS)
      return reply(r)
    }
    if (action === 'info' && req.method === 'GET') return reply(await this.core.info())
    if (action === 'info' && req.method === 'DELETE') return reply(await this.core.remove(bearer(req)))
    if (action === 'tickets' && req.method === 'POST') return reply(await this.core.ticket(await readJson(req)))
    if ((action === 'host' || action === 'guest') && req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      let meta: SocketMeta
      if (action === 'host') {
        const r = await this.core.checkHost(url.searchParams.get('token'))
        if (!r.ok) return reply(r)
        meta = { role: 'host', openedAt: Date.now() }
        await this.state.storage.setAlarm(Date.now() + ROOM_TTL_MS)
      } else {
        const r = await this.core.redeem(url.searchParams.get('ticket'))
        if (!r.ok) return reply(r)
        meta = r.value
      }
      const pair = new WebSocketPair()
      const server = pair[1]
      this.state.acceptWebSocket(server, [meta.role])
      server.serializeAttachment(meta)
      this.core.opened(server, meta)
      return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit)
    }
    return json({ error: 'not_found' }, 404)
  }

  webSocketMessage(ws: CfWebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== 'string') return ws.close(1003, 'text only')
    this.core.message(ws, ws.deserializeAttachment() as SocketMeta, message)
  }

  webSocketClose(ws: CfWebSocket): void {
    this.core.closed(ws.deserializeAttachment() as SocketMeta)
  }

  webSocketError(ws: CfWebSocket): void {
    this.core.closed(ws.deserializeAttachment() as SocketMeta)
  }

  /** Rooms nobody hosted for 30 days are forgotten. */
  async alarm(): Promise<void> {
    if (this.core.hostOnline()) {
      await this.state.storage.setAlarm(Date.now() + ROOM_TTL_MS)
      return
    }
    await this.state.storage.deleteAll()
  }
}

function bearer(req: Request): string | null {
  const h = req.headers.get('authorization') ?? ''
  return h.startsWith('Bearer ') ? h.slice(7) : null
}
