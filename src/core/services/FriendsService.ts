import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { LauncherError, isLauncherError, publicError, toPublicError } from '@shared/errors'
import type { ErrorCode } from '@shared/errors'
import { COORDINATOR_URL, MAX_HOSTED_SERVERS, describePath, hostedConfigSchema, roomType } from '@shared/friends'
import type { FriendConnection, FriendServer, FriendsState, HostedConfig, HostedPeer, HostedServerState, PathInfo } from '@shared/friends'
import type { Unsubscribe } from '@shared/ipc'
import type { LinkServer } from '@shared/linkProtocol'
import { normalizeInviteCode } from '@shared/p2pProtocol'
import type { CoordinatorError, CreateRoomRequest, CreateRoomResponse, RoomInfo, ServerType, TicketRequest, TicketResponse } from '@shared/p2pProtocol'
import type { NetCommand, NetEvent } from '@shared/netWorker'
import type { JoinTarget } from '@shared/servers'
import type { KeyValueStore, Logger } from '../ports'
import type { HostedServerController } from './HostedServer'

export class CoordinatorFailure extends Error {
  constructor(readonly status: number, readonly code: CoordinatorError | 'network') {
    super(`coordinator: ${code} (${status})`)
  }
}

export interface CoordinatorApi {
  createRoom(req: CreateRoomRequest): Promise<CreateRoomResponse>
  info(code: string): Promise<RoomInfo>
  ticket(code: string, req: TicketRequest): Promise<TicketResponse>
  remove(code: string, hostToken: string): Promise<void>
}

export interface NetPort {
  send(cmd: NetCommand): Promise<void>
  onEvent(cb: (e: NetEvent) => void): Unsubscribe
}

export interface FriendsDeps {
  store: KeyValueStore
  server: HostedServerController
  net: NetPort
  coordinator: CoordinatorApi
  serversDir: string
  /** The current nickname, or null when none is set. */
  nickname(): string | null
  /** What stays the same for the selected MC World account of this launcher, or null when nobody is signed in. */
  account(): string | null
  /** Runs `use` with the selected MC World account's access token; null when no account is selected. */
  withAccountToken<T>(use: (token: string) => Promise<T>): Promise<T> | null
  /** Starts the game and joins the server at `target` (installs that version first when needed). */
  play(target: JoinTarget, version: string): Promise<void>
  /** Notified whenever the game stops running. */
  onGameStopped(cb: () => void): Unsubscribe
  /** Throws when no server may start now (the launcher is installing its update). */
  beforeStart?(): void
  logger: Logger
  /** One JSON line per connection attempt with the ICE result (logs/p2p.jsonl), to measure how often direct works. */
  record(entry: object): void
  coordinatorUrl?: string
  /** Test builds only: offer only ICE candidates of this type (e.g. `srflx`) to force the STUN path on one machine. */
  onlyCandidates?: string | undefined
  now?: () => number
}

interface SavedHosted {
  id: string
  name: string
  config: HostedConfig
  code: string | null
  hostToken: string | null
  /** The MC World account that manages it from the site: whoever was signed in when it was made, or who chose it later. */
  owner?: string | null
}
type SavedFriend = Pick<FriendServer, 'code' | 'name' | 'version' | 'type' | 'hostNickname'>

const SERVERS = 'friends.servers'
/** Launchers before 0.20 knew one server. It stays here too, so going back to such a version keeps the first server. */
const HOSTED = 'friends.hosted'
const isSaved = (s: SavedHosted | null | undefined): s is SavedHosted => typeof s?.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(s.id) && hostedConfigSchema.safeParse(s.config).success
const FRIENDS = 'friends.list'

const COORDINATOR_TO_CODE: Partial<Record<CoordinatorError | 'network', ErrorCode>> = {
  network: 'FRIENDS_OFFLINE',
  not_found: 'INVITE_NOT_FOUND',
  host_offline: 'HOST_OFFLINE',
  name_taken: 'NAME_TAKEN',
  room_full: 'HOST_OFFLINE',
  account_invalid: 'ACCOUNT_REAUTH_REQUIRED',
}

function fromCoordinator(e: unknown): LauncherError {
  if (isLauncherError(e)) return e
  if (e instanceof CoordinatorFailure) return new LauncherError(COORDINATOR_TO_CODE[e.code] ?? 'FRIENDS_OFFLINE', { details: e.message })
  return new LauncherError('FRIENDS_OFFLINE', { cause: e })
}

/**
 * Friends servers: the player's own servers (each with its room on the coordinator, one of them running at a time) and the friends' servers
 * added by invite code, with their online status and the direct connection used to play on them.
 */
export class FriendsService {
  private readonly listeners = new Set<(s: FriendsState) => void>()
  /** The server the controller runs or ran last: its state and log are of this one. */
  private active: string | null = null
  private link: FriendsState['link'] = 'off'
  private hostedOnline = false
  private peers: HostedPeer[] = []
  private readonly online = new Map<string, boolean | null>()
  private readonly connections = new Map<string, FriendConnection>()
  private readonly pending = new Map<number, { resolve: (v: { port: number; path: PathInfo | null }) => void; reject: (e: unknown) => void }>()
  private nextId = 1
  private hostError: HostedServerState['error']
  /** The latest start. A stop, a removal and the end of the launcher call it off, wherever it is. */
  private launch: { asking: boolean; cancelled: boolean } | null = null
  private closing = false
  /** Friend server the running game was started for: its connection closes when the game stops. */
  private playingOn: string | null = null

  constructor(private readonly d: FriendsDeps) {
    d.server.onChange(() => this.publish())
    d.net.onEvent((e) => this.onNet(e))
    d.onGameStopped(() => {
      const code = this.playingOn
      this.playingOn = null
      if (code) this.disconnect(code)
    })
  }

  private get url(): string {
    return this.d.coordinatorUrl ?? COORDINATOR_URL
  }

  // --- state ------------------------------------------------------------------------------------------------------

  private savedServers(): SavedHosted[] {
    const raw = this.d.store.get<SavedHosted[]>(SERVERS), old = this.d.store.get<SavedHosted | null>(HOSTED)
    const list = Array.isArray(raw) ? raw.filter(isSaved) : []
    // Created by an older launcher, before this version or after going back to that one.
    return isSaved(old) && !list.some((s) => s.id === old.id) ? [old, ...list] : list
  }

  private save(servers: SavedHosted[]): void {
    this.d.store.set(SERVERS, servers)
    // null, not undefined: the config store refuses undefined values (it would throw and keep the server).
    this.d.store.set(HOSTED, servers[0] ?? null)
  }

  private patch(id: string, patch: Partial<SavedHosted>): SavedHosted {
    const next = { ...this.saved(id), ...patch }
    this.save(this.savedServers().map((s) => (s.id === id ? next : s)))
    return next
  }

  private saved(id: string): SavedHosted {
    const found = this.savedServers().find((s) => s.id === id)
    if (!found) throw new LauncherError('INVALID_INPUT', { details: 'no such server' })
    return found
  }

  private savedFriends(): SavedFriend[] {
    const raw = this.d.store.get<SavedFriend[]>(FRIENDS)
    return Array.isArray(raw) ? raw.filter((f) => typeof f?.code === 'string' && normalizeInviteCode(f.code) === f.code) : []
  }

  state(): FriendsState {
    const account = this.d.account()
    const servers = this.savedServers().map((saved): HostedServerState => {
      const active = saved.id === this.active, asking = active && this.asking()
      const snap = active && !asking ? this.d.server.state() : null
      const running = snap?.status === 'running'
      return {
        id: saved.id, name: saved.name, config: saved.config, status: asking ? 'preparing' : snap?.status ?? 'stopped', progress: snap?.progress, code: saved.code,
        online: running && this.hostedOnline, peers: running ? this.peers : [], players: snap?.players ?? [],
        error: active && !asking ? snap?.error ?? this.hostError : undefined, site: account ? saved.owner === account : null,
      }
    })
    const friends = this.savedFriends().map((f): FriendServer => ({
      ...f, online: this.online.get(f.code) ?? null, connection: this.connections.get(f.code) ?? { state: 'idle' },
    }))
    return { servers, friends, link: this.link }
  }

  onChange(cb: (s: FriendsState) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private publish(): FriendsState {
    const s = this.state()
    for (const cb of [...this.listeners]) cb(s)
    return s
  }

  // --- own server -------------------------------------------------------------------------------------------------

  setLink(link: FriendsState['link']): void {
    if (link === this.link) return
    this.link = link
    this.publish()
  }

  /** Another account was selected, or its sign-in has ended. */
  readonly accountChanged = (): void => void this.publish()

  /** The player lets the account of this launcher manage the server from the site, or takes that back. */
  setSite(id: string, on: boolean): FriendsState {
    const account = this.d.account()
    if (!account) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
    this.patch(id, { owner: on ? account : null })
    return this.publish()
  }

  /** What the site may see: only the servers of the selected account. A server of an older launcher waits for the word of the player. */
  linkServers(): LinkServer[] {
    return this.state().servers.filter((s) => s.site).map((s) => ({
      id: s.id, name: s.name, version: s.config.version, type: s.config.type, status: s.status === 'preparing' ? 'starting' : s.status, players: s.players, maxPlayers: s.config.maxPlayers,
    }))
  }

  async createServer(name: string, config: HostedConfig): Promise<FriendsState> {
    if (this.savedServers().length >= MAX_HOSTED_SERVERS) throw new LauncherError('INVALID_INPUT', { details: 'too many servers' })
    if (!this.d.nickname()) throw new LauncherError('NICKNAME_REQUIRED')
    const id = randomUUID()
    await this.d.server.create(join(this.d.serversDir, id), name, config)
    this.save([...this.savedServers(), { id, name, config, code: null, hostToken: null, owner: this.d.account() }])
    this.d.logger.info('hosted server created', { version: config.version, type: config.type })
    // The room can also be created on the first start when the coordinator is unreachable now.
    await this.ensureRoom(id).catch((e: unknown) => this.d.logger.warn('could not create the room yet', { error: String(e) }))
    return this.publish()
  }

  async updateServer(id: string, config: HostedConfig): Promise<FriendsState> {
    const saved = this.saved(id)
    if (this.active === id && (this.asking() || this.d.server.isActive())) throw new LauncherError('ALREADY_RUNNING')
    // The version and type are fixed: an existing world must not be opened by an older or different server.
    const next = { ...config, version: saved.config.version, type: saved.config.type }
    await this.d.server.updateConfig(join(this.d.serversDir, id), saved.name, next)
    this.patch(id, { config: next })
    return this.publish()
  }

  private async ensureRoom(id: string): Promise<SavedHosted> {
    const saved = this.saved(id)
    if (saved.code && saved.hostToken) {
      // Recreate the room when the coordinator forgot it (unused for 30 days).
      const exists = await this.d.coordinator.info(saved.code).then(() => true, (e: unknown) => !(e instanceof CoordinatorFailure && e.code === 'not_found'))
      if (exists) return saved
    }
    const nickname = this.d.nickname()
    if (!nickname) throw new LauncherError('NICKNAME_REQUIRED')
    const room = await this.d.coordinator.createRoom({ name: saved.name, version: saved.config.version, type: roomType(saved.config.type), hostNickname: nickname }).catch((e: unknown) => {
      throw fromCoordinator(e)
    })
    if (!this.savedServers().some((s) => s.id === id)) {
      // Removed while the room was being made.
      await this.d.coordinator.remove(room.code, room.hostToken).catch(() => undefined)
      throw new LauncherError('CANCELLED')
    }
    this.d.logger.info('friends room created', { code: room.code })
    return this.patch(id, { code: room.code, hostToken: room.hostToken })
  }

  private asking(): boolean { return this.launch !== null && this.launch.asking && !this.launch.cancelled }

  async startServer(id: string): Promise<FriendsState> {
    const saved = this.saved(id)
    // One at a time: two servers would share the memory meant for one.
    if (this.asking() || this.d.server.isActive()) throw new LauncherError('ALREADY_RUNNING')
    if (this.closing) throw new LauncherError('CANCELLED')
    this.d.beforeStart?.()
    const launch = { asking: true, cancelled: false }
    this.launch = launch
    this.active = id
    this.hostError = undefined
    this.publish()
    let room: SavedHosted
    try {
      room = await this.ensureRoom(id)
      // Stopped, removed or closed while the coordinator was answering: nothing may start behind the back of the player.
      if (launch.cancelled) throw new LauncherError('CANCELLED')
    } catch (e) {
      launch.asking = false
      if (!launch.cancelled) this.hostError = toPublicError(e)
      this.publish()
      throw e
    }
    launch.asking = false
    void this.d.server.start(join(this.d.serversDir, id), saved.config).then(
      (port) => {
        if (launch.cancelled) return
        this.d.logger.info('friends room going online', { code: room.code })
        void this.d.net.send({ t: 'host-start', coordinatorUrl: this.url, code: room.code!, hostToken: room.hostToken!, serverPort: port, mobPack: saved.config.type === 'paper', onlyCandidates: this.d.onlyCandidates })
      },
      () => undefined, // the controller's state carries the error
    )
    return this.publish()
  }

  async stopServer(id = this.active): Promise<FriendsState> {
    if (id !== null && id === this.active) await this.halt()
    return this.publish()
  }

  private async halt(): Promise<void> {
    if (this.launch) this.launch.cancelled = true
    this.hostedOnline = false
    this.peers = []
    // The world is saved even when the network window has nothing to say.
    await Promise.all([this.d.net.send({ t: 'host-stop' }), this.d.server.stop()])
  }

  async deleteServer(id: string): Promise<FriendsState> {
    const saved = this.savedServers().find((s) => s.id === id)
    if (!saved) return this.publish()
    // Nothing remote may keep the server in the launcher: a stop or coordinator failure is logged and removal goes on.
    await this.stopServer(id).catch((e: unknown) => this.d.logger.warn('could not stop the server before removing it', { error: String(e) }))
    // Off the list before the coordinator is asked: the server cannot be started any more.
    this.save(this.savedServers().filter((s) => s.id !== id))
    if (this.active === id) this.active = null
    this.publish()
    if (saved.code && saved.hostToken) {
      await this.d.coordinator.remove(saved.code, saved.hostToken).catch((e: unknown) => {
        if (e instanceof CoordinatorFailure && e.code === 'not_found') this.d.logger.info('the room was already gone', { code: saved.code })
        else this.d.logger.warn('could not delete the room (it expires on its own)', { error: String(e) })
      })
    }
    this.d.logger.info('hosted server removed from the launcher (world folder kept)', { id })
    return this.publish()
  }

  serverDir(id: string): string | null {
    return this.savedServers().some((s) => s.id === id) ? join(this.d.serversDir, id) : null
  }

  serverLog(id: string): string[] {
    return id === this.active ? this.d.server.log() : []
  }

  async playOwn(id: string): Promise<void> {
    const saved = this.saved(id)
    const { status, port } = this.d.server.state()
    if (id !== this.active || status !== 'running' || !port) throw new LauncherError('INVALID_INPUT', { details: 'the server is not running' })
    this.playingOn = null
    await this.d.play({ host: '127.0.0.1', port }, saved.config.version)
  }

  // --- friends' servers -------------------------------------------------------------------------------------------

  async addFriend(raw: string): Promise<FriendsState> {
    const code = normalizeInviteCode(raw)
    if (!code) throw new LauncherError('INVITE_NOT_FOUND')
    if (this.savedServers().some((s) => s.code === code)) throw new LauncherError('INVALID_INPUT', { details: 'this is your own server' })
    const info = await this.d.coordinator.info(code).catch((e: unknown) => {
      throw fromCoordinator(e)
    })
    const entry: SavedFriend = { code, name: info.name, version: info.version, type: info.type as ServerType, hostNickname: info.hostNickname }
    this.d.store.set(FRIENDS, [entry, ...this.savedFriends().filter((f) => f.code !== code)])
    this.online.set(code, info.online)
    this.d.logger.info('friend server added', { code })
    return this.publish()
  }

  removeFriend(code: string): FriendsState {
    this.disconnect(code)
    this.d.store.set(FRIENDS, this.savedFriends().filter((f) => f.code !== code))
    this.online.delete(code)
    return this.publish()
  }

  /** Online status (and name changes) of every friend server; failures leave the last value. */
  async refresh(): Promise<FriendsState> {
    const list = this.savedFriends()
    await Promise.all(list.map(async (f) => {
      try {
        const info = await this.d.coordinator.info(f.code)
        this.online.set(f.code, info.online)
        if (info.name !== f.name || info.hostNickname !== f.hostNickname) {
          this.d.store.set(FRIENDS, this.savedFriends().map((x) => (x.code === f.code ? { ...x, name: info.name, hostNickname: info.hostNickname } : x)))
        }
      } catch (e) {
        if (e instanceof CoordinatorFailure && e.code === 'not_found') this.online.set(f.code, false)
      }
    }))
    return this.publish()
  }

  /** Direct connection to a friend's server; resolves with the localhost port the game connects to. */
  async connect(code: string): Promise<number> {
    const friend = this.savedFriends().find((f) => f.code === code)
    if (!friend) throw new LauncherError('INVITE_NOT_FOUND')
    const current = this.connections.get(code)
    if (current?.state === 'connected') return current.port
    const nickname = this.d.nickname()
    if (!nickname) throw new LauncherError('NICKNAME_REQUIRED')
    this.connections.set(code, { state: 'connecting' })
    this.publish()
    const started = (this.d.now ?? Date.now)()
    try {
      const ticket = await (this.d.withAccountToken((token) => this.d.coordinator.ticket(code, { nickname, mcworldToken: token })) ??
        this.d.coordinator.ticket(code, { nickname })).catch((e: unknown) => {
        throw fromCoordinator(e)
      })
      this.online.set(code, true)
      const id = this.nextId++
      const result = await new Promise<{ port: number; path: PathInfo | null }>((resolve, reject) => {
        this.pending.set(id, { resolve, reject })
        void this.d.net.send({ t: 'guest-connect', id, coordinatorUrl: this.url, code, ticket: ticket.ticket, onlyCandidates: this.d.onlyCandidates }).catch(reject)
      }).finally(() => this.pending.delete(id))
      this.connections.set(code, { state: 'connected', port: result.port, path: result.path ?? undefined })
      this.d.record({ at: new Date().toISOString(), role: 'guest', result: 'direct', path: result.path, ms: (this.d.now ?? Date.now)() - started, verified: ticket.verified })
      this.publish()
      return result.port
    } catch (e) {
      const error = toPublicError(e)
      this.connections.set(code, { state: 'failed', error, reason: error.details })
      if (error.code === 'HOST_OFFLINE') this.online.set(code, false)
      if (error.code === 'P2P_FAILED' || error.code === 'P2P_VPN') this.d.record({ at: new Date().toISOString(), role: 'guest', result: 'failed', reason: error.details, ms: (this.d.now ?? Date.now)() - started })
      this.publish()
      throw e
    }
  }

  disconnect(code: string): void {
    if (!this.connections.has(code)) return
    this.connections.delete(code)
    void this.d.net.send({ t: 'guest-close', code })
    this.publish()
  }

  async playFriend(code: string): Promise<void> {
    const friend = this.savedFriends().find((f) => f.code === code)
    if (!friend) throw new LauncherError('INVITE_NOT_FOUND')
    const port = await this.connect(code)
    this.playingOn = code
    try {
      await this.d.play({ host: '127.0.0.1', port }, friend.version)
    } catch (e) {
      this.playingOn = null
      throw e
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true
    for (const code of [...this.connections.keys()]) this.disconnect(code)
    // Whatever the list says: no Java may outlive the launcher.
    await this.halt().catch((e: unknown) => this.d.logger.warn('could not stop the server while closing', { error: String(e) }))
  }

  private onNet(e: NetEvent): void {
    if (e.t === 'log') {
      this.d.logger[e.level](e.msg, e.data)
      return
    }
    if (e.t === 'host-state') {
      for (const p of e.peers) {
        const before = this.peers.find((x) => x.peer === p.peer)
        if (before?.state !== p.state && p.state !== 'connecting') {
          this.d.record({ at: new Date().toISOString(), role: 'host', result: p.state === 'connected' ? 'direct' : 'failed', path: p.path, reason: p.reason, verified: p.verified })
        }
      }
      this.hostedOnline = e.online
      this.peers = e.peers
      this.publish()
      return
    }
    if (e.t === 'guest-connected') {
      this.d.logger.info('friend server connection ready', { code: e.code, port: e.port, path: e.path ? describePath(e.path) : 'unknown' })
      this.pending.get(e.id)?.resolve({ port: e.port, path: e.path })
      return
    }
    if (e.t === 'guest-failed') {
      const code: ErrorCode = e.kind === 'host-left' ? 'HOST_OFFLINE' : e.kind === 'coordinator' ? 'FRIENDS_OFFLINE' : e.vpn ? 'P2P_VPN' : 'P2P_FAILED'
      this.pending.get(e.id)?.reject(new LauncherError(code, { details: e.reason }))
      return
    }
    if (e.t === 'guest-lost') {
      if (!this.connections.has(e.code)) return
      this.connections.set(e.code, { state: 'failed', error: publicError('P2P_FAILED'), reason: e.reason })
      this.publish()
    }
  }
}
