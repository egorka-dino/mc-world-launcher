import { randomUUID } from 'node:crypto'
import { linkActionSchema } from '@shared/linkActions'
import type { LinkAction } from '@shared/linkActions'
import { LINK_ID_RE, LINK_PING_MS, LINK_RENEW_MS } from '@shared/linkProtocol'
import type { FromLauncher, LinkResult, LinkServer, ToLauncher } from '@shared/linkProtocol'
import { PING, PONG } from '@shared/p2pProtocol'
import type { KeyValueStore, Logger } from '../ports'

export interface LinkSocketLike {
  readyState: number
  onopen: ((ev: unknown) => void) | null
  onclose: ((ev: { code: number }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  send(text: string): void
  close(code?: number, reason?: string): void
}

/** `none` — no account; `denied` — its sign-in has ended; `unsupported` — the site or the coordinator is older than this launcher. */
export type LinkTicket = { ticket: string } | { problem: 'none' | 'denied' | 'unsupported' | 'offline' }

export interface LauncherLinkDeps {
  store: KeyValueStore
  /** The selected MC World account of this launcher (its local id), or null. */
  account(): string | null
  ticket(device: string): Promise<LinkTicket>
  socket(ticket: string): LinkSocketLike
  /** What this account's servers look like now. The first call after a sign-in also claims servers nobody owns. */
  servers(owner: string): LinkServer[]
  perform(serverId: string, action: LinkAction): Promise<LinkResult>
  onState(state: 'off' | 'connecting' | 'on'): void
  logger: Logger
  now?: () => number
}

const DEVICE = 'link.device', JOURNAL = 'link.journal'
/** An action lives minutes; the memory of it lives much longer, so a late repeat is always recognised. */
const JOURNAL_MS = 24 * 3600 * 1000, JOURNAL_MOST = 300
interface Done { id: string; at: number; result?: LinkResult }

/**
 * The connection to the MC World site while the launcher is open and signed in, whether or not a server is running. Each action is
 * checked, performed once and answered. The list of performed actions is on disk: neither a second delivery nor a restart of the
 * launcher repeats one.
 */
export class LauncherLink {
  private ws: LinkSocketLike | null = null
  private linked: string | null = null
  private owner: string | null = null
  private ping: ReturnType<typeof setInterval> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private renew: ReturnType<typeof setTimeout> | undefined
  private backoff = 2000
  private round = 0
  private stopped = true
  private heard = 0
  private clock = 0
  private lastServers = ''
  private readonly running = new Set<string>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: LauncherLinkDeps) {}

  private now(): number { return (this.d.now ?? Date.now)() }

  start(): void {
    this.stopped = false
    this.sync()
  }

  stop(): void {
    this.stopped = true
    this.close()
    this.d.onState('off')
  }

  /** The account may have changed: the link always belongs to the selected one. */
  readonly sync = (): void => {
    if (this.stopped || this.d.account() === this.linked) return
    this.close()
    this.backoff = 2000
    void this.open()
  }

  /** The servers changed: the site sees it at once. */
  readonly publish = (): void => {
    if (!this.owner) return
    const servers = this.d.servers(this.owner), text = JSON.stringify(servers)
    if (text === this.lastServers || !this.send({ t: 'servers', servers })) return
    this.lastServers = text
  }

  private close(): void {
    this.round++
    clearTimeout(this.retry)
    clearTimeout(this.renew)
    clearInterval(this.ping)
    this.linked = null
    this.owner = null
    this.lastServers = ''
    const ws = this.ws
    this.ws = null
    ws?.close(1000, 'closed')
  }

  private device(): string {
    const saved = this.d.store.get<string>(DEVICE)
    if (typeof saved === 'string' && LINK_ID_RE.test(saved)) return saved
    const fresh = randomUUID()
    this.d.store.set(DEVICE, fresh)
    return fresh
  }

  private async open(): Promise<void> {
    const account = this.d.account(), round = this.round
    this.linked = account
    if (!account) return this.d.onState('off')
    this.d.onState('connecting')
    const answer = await this.d.ticket(this.device()).catch((): LinkTicket => ({ problem: 'offline' }))
    if (this.stopped || round !== this.round) return
    if (!('ticket' in answer)) {
      if (answer.problem !== 'offline') this.d.onState('off')
      return this.again(answer.problem === 'offline' ? undefined : 15 * 60_000)
    }
    const ws = this.d.socket(answer.ticket)
    this.ws = ws
    ws.onopen = () => {
      this.heard = this.now()
      clearInterval(this.ping)
      this.ping = setInterval(() => {
        // The computer slept or the network changed: the socket looks open and says nothing.
        if (this.now() - this.heard > LINK_PING_MS * 2.5) return this.lost(ws)
        if (ws.readyState === 1) ws.send(PING)
      }, LINK_PING_MS)
    }
    ws.onmessage = (ev) => {
      if (this.ws !== ws || typeof ev.data !== 'string') return
      this.heard = this.now()
      if (ev.data === PONG) return
      try {
        this.handle(JSON.parse(ev.data) as ToLauncher)
      } catch (e) {
        this.d.logger.warn('site link: a message was not understood', { error: String(e) })
      }
    }
    ws.onclose = () => this.lost(ws)
    ws.onerror = () => undefined
    this.renew = setTimeout(() => {
      this.close()
      void this.open()
    }, LINK_RENEW_MS)
  }

  private lost(ws: LinkSocketLike): void {
    if (this.ws !== ws) return
    clearInterval(this.ping)
    clearTimeout(this.renew)
    this.ws = null
    this.owner = null
    this.lastServers = ''
    ws.close(1000, 'lost')
    this.d.onState('connecting')
    this.again()
  }

  private again(ms = this.backoff): void {
    clearTimeout(this.retry)
    this.backoff = Math.min(this.backoff * 2, 5 * 60_000)
    this.retry = setTimeout(() => void this.open(), ms + Math.random() * 1000)
  }

  private send(message: FromLauncher): boolean {
    if (this.ws?.readyState !== 1) return false
    this.ws.send(JSON.stringify(message))
    return true
  }

  private handle(message: ToLauncher): void {
    if (message.t === 'welcome') {
      this.backoff = 2000
      this.clock = message.now - this.now()
      this.owner = message.account
      this.d.onState('on')
      this.publish()
      return
    }
    if (message.t === 'action') void this.receive(message)
  }

  private journal(): Done[] {
    const saved = this.d.store.get<Done[]>(JOURNAL)
    return Array.isArray(saved) ? saved.filter((d) => typeof d?.id === 'string' && typeof d.at === 'number') : []
  }

  private write(entry: Done): void {
    const oldest = this.now() - JOURNAL_MS
    this.d.store.set(JOURNAL, [...this.journal().filter((d) => d.id !== entry.id && d.at > oldest), entry].slice(-JOURNAL_MOST))
  }

  /** One after another: a command never lands in the middle of a mob being written. */
  private receive(message: Extract<ToLauncher, { t: 'action' }>): Promise<unknown> {
    if (this.running.has(message.id)) return Promise.resolve()
    this.running.add(message.id)
    return this.queue = this.queue.then(() => this.take(message)).catch((e: unknown) => this.d.logger.warn('site link: an action broke', { error: String(e) }))
      .finally(() => this.running.delete(message.id))
  }

  private async take({ id, serverId, expiresAt, action }: Extract<ToLauncher, { t: 'action' }>): Promise<void> {
    if (!LINK_ID_RE.test(String(id))) return
    const known = this.journal().find((d) => d.id === id)
    // Performed before, or cut off in the middle when the launcher was closed: never a second time.
    if (known) return void this.send({ t: 'result', id, result: known.result ?? { ok: false, error: 'INTERRUPTED' } })
    const refuse = (error: 'EXPIRED' | 'REFUSED' | 'SERVER_UNKNOWN') => {
      this.d.logger.warn('site link: an action was refused', { kind: String((action as { kind?: unknown } | undefined)?.kind).slice(0, 40), error })
      const result: LinkResult = { ok: false, error }
      this.write({ id, at: this.now(), result })
      this.send({ t: 'result', id, result })
    }
    if (typeof expiresAt !== 'number' || this.now() + this.clock > expiresAt) return refuse('EXPIRED')
    const parsed = linkActionSchema.safeParse(action)
    if (!parsed.success) return refuse('REFUSED')
    // The server must be one of this account: another account of the same computer does not reach it.
    if (!this.owner || !this.d.servers(this.owner).some((s) => s.id === serverId)) return refuse('SERVER_UNKNOWN')
    this.write({ id, at: this.now() })
    this.send({ t: 'started', id })
    // The kind only: a command may carry what a child has written.
    this.d.logger.info('site link: performing an action', { kind: parsed.data.kind })
    const result = await this.d.perform(serverId, parsed.data).catch((): LinkResult => ({ ok: false, error: 'FAILED' }))
    this.write({ id, at: this.now(), result })
    this.publish()
    this.send({ t: 'result', id, result })
  }
}

