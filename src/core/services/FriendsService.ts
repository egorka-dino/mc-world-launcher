import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { LauncherError, isLauncherError, publicError, toPublicError } from '@shared/errors'
import type { ErrorCode, PublicError } from '@shared/errors'
import { PLAYER_RE } from '@shared/linkActions'
import { COORDINATOR_URL, HOSTED_FEATURES, MAX_HOSTED_SERVERS, describePath, hostedConfigSchema } from '@shared/friends'
import type { FriendConnection, FriendServer, FriendsState, HostedConfig, HostedFeature, HostedPeer, HostedServerState, PathInfo } from '@shared/friends'
import { addonKind } from '@shared/addons'
import type { AddonChange, AddonFileResult, AddonMismatch, AddonUpdateResult, AddonUpdates, ServerAddon } from '@shared/addons'
import type { Unsubscribe } from '@shared/ipc'
import type { LinkServer } from '@shared/linkProtocol'
import { normalizeInviteCode } from '@shared/p2pProtocol'
import type { CoordinatorError, CreateRoomRequest, CreateRoomResponse, RoomInfo, ServerType, TicketRequest, TicketResponse } from '@shared/p2pProtocol'
import type { NetCommand, NetEvent } from '@shared/netWorker'
import type { JoinTarget } from '@shared/servers'
import { readFriendMods, writeFriendMods } from '@shared/friendMods'
import type { FriendMod, FriendModsState, JoinMods, OwnServerMod } from '@shared/friendMods'
import type { KeyValueStore, Logger } from '../ports'
import type { AddonMove, AddonServer, AddonsPort, ConfigPlace, UpdateWatch } from './Addons'
import { isOperator, readOperators, rememberOperators, writeOperator } from './Operators'
import { levelName } from './HostedServer'
import type { HostedServerController } from './HostedServer'
import { MobSupport } from './MobSupport'
import type { ChangingServer, CopyPlace, MobSupportState, ServerCopy } from './MobSupport'
import type { JoinModsPort } from './JoinMods'
import { modsError } from './MissingMods'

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
  /** The copy of a world made before the server is changed. */
  copy: ServerCopy
  /** The plugins and mods of the own servers. */
  addons: AddonsPort
  /** The current nickname, or null when none is set. */
  nickname(): string | null
  /** What stays the same for the selected MC World account of this launcher, or null when nobody is signed in. */
  account(): string | null
  /** Runs `use` with the selected MC World account's access token; null when no account is selected. */
  withAccountToken<T>(use: (token: string) => Promise<T>): Promise<T> | null
  /** Starts the game and joins the server at `target` (installs that version first when needed). */
  play(target: JoinTarget, version: string, mods: JoinMods, serverName: string): Promise<void>
  /** The mods a friend's server needs in this game. */
  mods: Pick<JoinModsPort, 'compare' | 'install'>
  /** The player's own mods from the MC World catalog get the version that is first there now, unless a game works with them. Never rejects. */
  updateMods(version: string, watch: Omit<UpdateWatch, 'failed'>): Promise<void>
  /** Notified whenever the game stops running. */
  onGameStopped(cb: () => void): Unsubscribe
  /** Throws when no server may start now (the launcher is installing its update). */
  beforeStart?(): void
  logger: Logger
  /** One JSON line per connection attempt with the ICE result (logs/p2p.jsonl), to measure how often direct works. */
  record(entry: object): void
  coordinatorUrl?: string
  /** Between two questions to the plugins for mobs that do not answer yet. */
  mobsPauseMs?: number | undefined
  /** Test builds only: offer only ICE candidates of this type (e.g. `srflx`) to force the STUN path on one machine. */
  onlyCandidates?: string | undefined
  now?: () => number
}

interface SavedHosted extends ChangingServer {
  id: string
  name: string
  config: HostedConfig
  code: string | null
  hostToken: string | null
  /** The MC World account that manages it from the site: whoever was signed in when it was made, or who chose it later. */
  owner?: string | null
  /** The nickname of the host that the launcher itself made an operator. One that was in ops.json before is not written here. */
  operator?: string | null
  /** The owner wants the newer plugins or mods from Modrinth, and the server was working. */
  renew?: boolean
  /** The world is being brought back from this copy. While it is here, no server may open the world. */
  restoring?: { level: string; copy: CopyPlace } | undefined
}
const featuresOf = (s: SavedHosted): HostedFeature[] => HOSTED_FEATURES.filter((f) => s.features?.includes(f))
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
  private readonly asked = new Map<number, (mods: string | null) => void>()
  private readonly joinMods = new Map<string, FriendModsState>()
  /** The friend's server that Play is getting ready. */
  private preparing: { code: string; abort: AbortController } | null = null
  private nextId = 1
  private hostError: HostedServerState['error']
  /** The latest start. A stop, a removal and the end of the launcher call it off, wherever it is. */
  private launch: { asking: boolean; cancelled: boolean } | null = null
  private closing = false
  /** The own server the host wants to play on as soon as it works. */
  private awaited: string | null = null
  /** Friend server the running game was started for: its connection closes when the game stops. */
  private playingOn: string | null = null
  private readonly mobs: MobSupport
  /** The nickname of the host the server was set up for; undefined — still to be done. */
  private crowned: string | null | undefined
  /** The nickname of the host that no friend may use, as the network window knows it. */
  private guarded: string | null = null
  private crowning: Promise<void> = Promise.resolve()
  /** What was last seen of the plugins and mods of every server. */
  private readonly addonsSeen = new Map<string, { count: number; pending: boolean }>()
  /** The servers whose plugins or mods are being changed now. */
  private readonly addonsBusy = new Set<string>()
  /** The servers whose world is being copied or brought back now. */
  private readonly worldBusy = new Set<string>()
  /** Why the latest start has not brought the newer plugins or mods. */
  private readonly renewErrors = new Map<string, PublicError>()
  /** The working server has not read its new settings yet. */
  private readonly configsChanged = new Set<string>()
  /** The mods from the catalogs the active server works with. */
  private running: Promise<OwnServerMod[]> = Promise.resolve([])
  /** What did not let the active server start, by its log. */
  private culprit: { file: string; title: string } | null = null

  constructor(private readonly d: FriendsDeps) {
    this.mobs = new MobSupport({
      server: d.server, copy: d.copy, logger: d.logger, pauseMs: d.mobsPauseMs,
      host: {
        saved: (id) => this.saved(id), list: () => this.savedServers(), patch: (id, patch) => void this.patch(id, patch),
        dir: (id) => join(d.serversDir, id), level: async (id) => levelName(await d.server.properties(join(d.serversDir, id))),
        begin: (id, features, spawned) => this.begin(id, features, spawned).then(({ ready }) => ready),
        crown: (id) => this.crown(id),
        settle: (id) => this.settleAddons(id),
        open: (id, port) => this.open(id, port), halt: () => this.halt(),
        running: (id) => this.active === id && d.server.state().status === 'running', closing: () => this.closing, changed: () => void this.publish(),
      },
    })
    let before = d.server.state().status
    d.server.onChange(({ status, error }) => {
      const ended = status !== before && (status === 'stopped' || status === 'error')
      before = status
      if (ended) this.awaited = null
      this.publish()
      this.followNickname()
      if (ended && this.active) void this.afterEnd(this.active, status === 'error' && error?.code === 'LAUNCH_FAILED')
    })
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
      const changing = this.mobs.state(saved.id), work = changing.state === 'working' ? changing : null
      // A working server goes on until the files are there. After that it is nobody's, even if it already works with the new ones.
      const hidden = work !== null && (work.step === 'files' ? snap?.status !== 'running' : !snap || ['stopped', 'error', 'running'].includes(snap.status))
      const running = snap?.status === 'running' && !hidden
      const status = asking || hidden ? 'preparing' : snap?.status ?? 'stopped'
      return {
        id: saved.id, name: saved.name, config: saved.config, features: featuresOf(saved), status, progress: snap?.progress ?? work?.progress, code: saved.code,
        online: running && this.hostedOnline, peers: running ? this.peers : [], players: running ? snap.players : [], operators: running ? snap.operators : [],
        error: active && !asking && !work ? this.startError(snap?.error ?? this.hostError) : undefined, addons: this.addonsSummary(saved, running, active), site: account ? saved.owner === account : null,
      }
    })
    const friends = this.savedFriends().map((f): FriendServer => ({
      ...f, online: this.online.get(f.code) ?? null, connection: this.connections.get(f.code) ?? { state: 'idle' }, mods: this.joinMods.get(f.code),
    }))
    return { servers, friends, link: this.link, nickname: this.d.nickname() }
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

  /** The words about a game that did not start are not for a server. */
  private startError(error: HostedServerState['error']): HostedServerState['error'] {
    if (error?.code !== 'LAUNCH_FAILED') return error
    const { culprit } = this
    return { ...error, ...(culprit ? publicError('ADDON_FAILED', { name: culprit.title }) : publicError('SERVER_FAILED')) }
  }

  // --- plugins and mods -------------------------------------------------------------------------------------------

  private addonsSummary(saved: SavedHosted, running: boolean, active: boolean): HostedServerState['addons'] {
    if (!addonKind(saved)) return null
    const seen = this.addonsSeen.get(saved.id)
    return { count: seen?.count ?? 0, restart: running && (seen?.pending === true || this.configsChanged.has(saved.id)), busy: this.addonsBusy.has(saved.id), ...(running && saved.renew ? { updateWaits: true } : {}), ...(this.renewErrors.has(saved.id) ? { updateError: this.renewErrors.get(saved.id) } : {}), ...(active && this.culprit ? { culprit: this.culprit } : {}) }
  }

  private addonServer(id: string): AddonServer | null {
    const saved = this.saved(id), kind = addonKind(saved)
    return kind && { dir: join(this.d.serversDir, id), version: saved.config.version, kind, mobs: featuresOf(saved).includes('mobs') }
  }

  private async settleAddons(id: string): Promise<AddonMove[]> {
    const server = this.addonServer(id)
    return server ? this.d.addons.settle(server) : []
  }

  /** A start by the owner: whatever happens to the update, the server starts with whole files. */
  private async updateAddons(id: string, progress: (fraction: number) => void, signal: AbortSignal): Promise<void> {
    const server = this.addonServer(id)
    if (!server) return
    const failed = (plugin: string, e: unknown) => {
      if (!signal.aborted) this.d.logger.warn('a plugin of a server was not updated', { plugin, error: toPublicError(e).code, details: toPublicError(e).details })
    }
    await this.d.addons.update(server, { progress, failed, signal }).catch((e: unknown) => failed('all', e))
    // Nothing is left here, unless even the way back has failed: then the update has to be finished.
    await this.d.addons.settle(server)
    if (this.saved(id).renew && !signal.aborted) {
      this.renewErrors.delete(id)
      try {
        const { kept } = await this.renew(id, server, { progress, failed, signal })
        if (kept.length) this.d.logger.info('some plugins of a server stay as they were', { kept })
        this.patch(id, { renew: false })
      } catch (e) {
        // Called off: the next start does it.
        if (!signal.aborted) {
          this.patch(id, { renew: false })
          this.renewErrors.set(id, toPublicError(e))
          failed('modrinth', e)
        }
      }
      await this.d.addons.settle(server)
    }
    void this.lookAtAddons(id).catch(() => undefined)
  }

  // --- newer versions from Modrinth and the way back --------------------------------------------------------------

  /** The copy is made only when there is something to change. */
  private renew(id: string, server: AddonServer, watch: UpdateWatch): Promise<{ kept: string[] }> {
    return this.d.addons.renew(server, async () => this.d.copy.save(server.dir, await this.level(id), server.kind), watch)
  }

  private async level(id: string): Promise<string> { return levelName(await this.d.server.properties(join(this.d.serversDir, id))) }

  /** Without the internet there is simply nothing to offer. */
  async addonUpdates(id: string): Promise<AddonUpdates> {
    const server = this.addonServer(id)
    if (!server) throw new LauncherError('INVALID_INPUT', { details: 'this server has no plugins' })
    const [titles, copy] = await Promise.all([
      this.d.addons.newer(server).catch((e: unknown) => { this.d.logger.warn('could not ask for newer plugins', { error: String(e) }); return [] }),
      this.level(id).then((level) => this.d.copy.latest(server.dir, level)).catch(() => null),
    ])
    return { titles, copy: copy?.madeAt ?? null }
  }

  /** Everything from Modrinth gets a newer version; a working server is not touched until its next start. */
  async renewAddons(id: string): Promise<AddonUpdateResult> {
    const server = this.addonServer(id)
    if (!server) throw new LauncherError('INVALID_INPUT', { details: 'this server has no plugins' })
    this.renewErrors.delete(id)
    if (this.free(id) && !this.idle(id)) {
      this.patch(id, { renew: true })
      this.publish()
      return { list: await this.d.addons.list(server), kept: [], waiting: true }
    }
    let kept: string[] = []
    await this.withWorld(id, async () => {
      await this.d.addons.settle(server)
      const failed = (plugin: string, e: unknown) => this.d.logger.warn('a plugin of a server was not updated', { plugin, error: toPublicError(e).code, details: toPublicError(e).details })
      ;({ kept } = await this.renew(id, server, { progress: () => undefined, failed }))
      this.patch(id, { renew: false })
    })
    return { list: await this.addons(id), kept, waiting: false }
  }

  /** The world, the settings and the plugins as they are in the copy. What was there until now becomes the copy, so nothing is lost. */
  async restoreCopy(id: string): Promise<ServerAddon[]> {
    const server = this.addonServer(id)
    if (!server) throw new LauncherError('INVALID_INPUT', { details: 'this server has no plugins' })
    await this.withWorld(id, async () => {
      await this.d.addons.settle(server)
      const level = await this.level(id), copy = await this.d.copy.latest(server.dir, level)
      if (!copy) throw new LauncherError('INVALID_INPUT', { details: 'there is no copy' })
      await this.d.copy.save(server.dir, level, server.kind, copy)
      this.patch(id, { restoring: { level, copy: { name: copy.name, id: copy.id } } })
      await this.finishRestoring(id)
    })
    this.renewErrors.delete(id)
    return this.addons(id)
  }

  /** May be repeated after any failure: the copy goes away only at the very end. */
  private async finishRestoring(id: string): Promise<void> {
    const { restoring, name, config } = this.saved(id), dir = join(this.d.serversDir, id)
    if (!restoring) return
    await this.d.copy.restore(dir, restoring.level, restoring.copy, true)
    // The settings of the server in the launcher are newer than the copy.
    await this.d.server.updateConfig(dir, name, config)
    this.patch(id, { restoring: undefined, renew: false })
    await this.d.copy.drop(dir, restoring.copy).catch((e: unknown) => this.d.logger.warn('could not remove the old copy of a world', { error: String(e) }))
    this.d.logger.info('a server was brought back from its copy')
  }

  /** Nothing else is going on with the files or the world of this server. */
  private free(id: string): boolean {
    const { change, restoring } = this.saved(id)
    return !this.addonsBusy.has(id) && !this.worldBusy.has(id) && this.mobs.busy !== id && !change && !restoring
  }

  /** While `work` goes on, the server cannot start and nobody else changes its files. */
  private async withWorld(id: string, work: () => Promise<void>): Promise<void> {
    if (this.closing) throw new LauncherError('CANCELLED')
    if (!this.free(id) || !this.idle(id)) throw new LauncherError('SERVER_BUSY')
    this.addonsBusy.add(id)
    this.worldBusy.add(id)
    this.publish()
    try {
      await work()
    } finally {
      this.addonsBusy.delete(id)
      this.worldBusy.delete(id)
      this.publish()
    }
  }

  /** What the previous launcher has not finished: a world half brought back, a copy half made. */
  private async tidy(id: string): Promise<void> {
    const { change, restoring } = this.saved(id)
    if (restoring) await this.withRestoring(id)
    if (!change && this.free(id)) await this.d.copy.tidy(join(this.d.serversDir, id))
  }
  private readonly returning = new Map<string, Promise<void>>()
  /** Before any start: no server opens a world that is only half back. */
  private withRestoring(id: string): Promise<void> {
    const work = this.returning.get(id) ?? this.finishRestoring(id).finally(() => { this.returning.delete(id); this.publish() })
    this.returning.set(id, work)
    return work
  }

  /** Looks at the folder again: the owner may have changed it too. */
  private async lookAtAddons(id: string): Promise<void> {
    if (!this.savedServers().some((s) => s.id === id)) return
    const server = this.addonServer(id)
    if (!server) return
    const now = { count: (await this.d.addons.list(server)).length, pending: await this.d.addons.pending(server) }, seen = this.addonsSeen.get(id)
    this.addonsSeen.set(id, now)
    if (seen?.count !== now.count || seen.pending !== now.pending) this.publish()
  }

  private lookAtAllAddons(): Promise<unknown> {
    return Promise.all(this.savedServers().map(({ id }) => this.lookAtAddons(id).catch((e: unknown) => this.d.logger.warn('could not look at the plugins of a server', { error: String(e) }))))
  }

  /** The server does not work any more: its files can be changed, and its log tells why it did not start. */
  private async afterEnd(id: string, failed: boolean): Promise<void> {
    try {
      const server = this.savedServers().some((s) => s.id === id) ? this.addonServer(id) : null
      // Support of mobs is being added: it takes care of the files itself.
      if (!server || this.mobs.busy === id) return
      if (failed) {
        const culprit = await this.d.addons.culprit(server, this.d.server.log())
        if (this.active === id && this.d.server.state().status === 'error') this.culprit = culprit
        this.publish()
      }
      if (this.idle(id)) await this.d.addons.settle(server)
      await this.lookAtAddons(id)
    } catch (e) {
      this.d.logger.warn('could not finish the changes of the plugins; the next start will', { error: String(e) })
    }
  }

  /** The files of this server may be touched. */
  private idle(id: string): boolean {
    return this.mobs.busy !== id && !(this.active === id && (this.asking() || this.d.server.isActive()))
  }

  async addons(id: string): Promise<ServerAddon[]> {
    const server = this.addonServer(id)
    if (!server) throw new LauncherError('INVALID_INPUT', { details: 'this server has no plugins' })
    const list = await this.d.addons.list(server)
    await this.lookAtAddons(id)
    return list
  }

  /** Never called for the site. */
  changeAddon(id: string, change: AddonChange): Promise<ServerAddon[]> {
    return this.editAddons(id, (server, idle) => this.d.addons.change(server, change, idle))
  }

  /** A file for another Minecraft waits here for what the owner decides. */
  private fileAsked: { id: string; path: string; hash: string } | null = null

  async addAddon(id: string, path: string, agreed?: string): Promise<AddonFileResult> {
    this.fileAsked = null
    let ask: AddonMismatch | null = null
    const list = await this.editAddons(id, async (server, idle) => { ask = await this.d.addons.add(server, path, idle, agreed) })
    return this.askAbout(id, path, ask) ?? { list }
  }

  private askAbout(id: string, path: string, ask: AddonMismatch | null): AddonFileResult | null {
    if (ask) this.fileAsked = { id, path, hash: ask.hash }
    return ask && { ask }
  }

  /** The owner wants the file all the same. */
  async addAskedAddon(id: string): Promise<AddonFileResult> {
    const file = this.fileAsked
    if (file?.id !== id) throw new LauncherError('INVALID_INPUT', { details: 'no file to add' })
    return this.addAddon(id, file.path, file.hash)
  }

  private async editAddons(id: string, work: (server: AddonServer, idle: () => boolean) => Promise<void>): Promise<ServerAddon[]> {
    const server = this.addonServer(id)
    if (!server) throw new LauncherError('INVALID_INPUT', { details: 'this server cannot have plugins' })
    if (this.closing) throw new LauncherError('CANCELLED')
    // While support of mobs is being added, and until the world is back after a failure, the list of the plugins is a part of the way back.
    if (!this.free(id)) throw new LauncherError('SERVER_BUSY')
    this.addonsBusy.add(id)
    this.publish()
    try {
      await work(server, () => this.idle(id))
    } finally {
      this.addonsBusy.delete(id)
      this.publish()
    }
    const list = await this.d.addons.list(server)
    if (this.active === id && this.culprit && !list.some((a) => a.enabled && a.file === this.culprit?.file)) {
      // What did not let the server start is off: nothing to warn about any more.
      this.culprit = null
      this.d.server.forgetError()
    }
    await this.lookAtAddons(id)
    this.publish()
    return list
  }

  /** Where the settings of the plugins or mods of this server are. */
  async configs(id: string): Promise<ConfigPlace> {
    const server = this.addonServer(id)
    if (!server) throw new LauncherError('INVALID_INPUT', { details: 'this server has no plugins or mods' })
    return { dir: server.dir, base: server.kind === 'plugin' ? 'plugins' : 'config', owners: await this.d.addons.owners(server) }
  }

  /** Changes a settings file. A working server learns about it at its next start, and only the owner decides when that is. */
  async editConfigs<T extends { revision: string }>(id: string, revision: string, work: (place: ConfigPlace) => Promise<T>): Promise<T> {
    if (this.mobs.busy === id || this.worldBusy.has(id) || this.saved(id).change || this.saved(id).restoring) throw new LauncherError('SERVER_BUSY')
    const result = await work(await this.configs(id))
    if (result.revision !== revision && !this.idle(id)) {
      this.configsChanged.add(id)
      this.publish()
    }
    return result
  }

  setLink(link: FriendsState['link']): void {
    if (link === this.link) return
    this.link = link
    this.publish()
  }

  /** Another account or nickname was selected, or the sign-in has ended. */
  readonly accountChanged = (): void => {
    this.publish()
    this.followNickname()
  }

  // --- operators --------------------------------------------------------------------------------------------------

  /**
   * The host changed the nickname while the server works, and maybe has joined under the new one by now. A server that does not work
   * learns it at its next start.
   */
  private followNickname(): void {
    const id = this.active
    if (id && this.d.server.state().status === 'running' && this.crowned !== this.d.nickname()) void this.crown(id)
  }

  /** The host is an operator of the own server, under the nickname of now and no other. A failure is not worth a server that does not start. */
  private crown(id: string): Promise<void> {
    this.crowning = this.crowning.then(() => this.crownNow(id)).catch((e: unknown) => this.d.logger.warn('could not make the host an operator', { error: String(e) }))
    return this.crowning
  }

  private async crownNow(id: string): Promise<void> {
    if (!this.savedServers().some((s) => s.id === id)) return
    const { server, net, serversDir } = this.d, dir = join(serversDir, id), host = this.d.nickname(), before = this.saved(id).operator ?? null
    const running = this.active === id && server.state().status === 'running'
    this.crowned = host
    // No friend may keep playing under this nickname when it gets the rights.
    if (running && this.guarded !== host) {
      await net.send({ t: 'host-nickname', nickname: host })
      this.guarded = host
    }
    let list = await readOperators(dir)
    if (!list) throw new Error('ops.json cannot be read')
    const set = async (nickname: string, on: boolean) => {
      if (!running) list = await writeOperator(dir, list!, nickname, on)
      else if (!(await server.setOperator(nickname, on))) throw new Error(`the server did not change the rights of ${nickname}`)
    }
    // The old one goes first and stays remembered until it is gone. Operators the launcher did not make itself are not touched.
    if (before !== null && before !== host && isOperator(list, before)) await set(before, false)
    const known = host !== null && isOperator(list, host)
    const own = host !== null && (!known || before === host) ? host : null
    if (own !== before) this.patch(id, { operator: own })
    if (host !== null && !known) {
      if (running && !server.state().players.includes(host)) this.crowned = undefined // when the host joins
      else await set(host, true)
    }
    if (!running) await rememberOperators(dir, list)
  }

  /** The host presses the crown next to a player. Never called for the site. */
  async setOperator(id: string, nickname: string, on: boolean): Promise<FriendsState> {
    if (!PLAYER_RE.test(nickname)) throw new LauncherError('INVALID_INPUT', { details: 'not a nickname' })
    if (this.state().servers.find((s) => s.id === id)?.status !== 'running') throw new LauncherError('INVALID_INPUT', { details: 'the server is not running' })
    if (nickname.toLowerCase() === this.d.nickname()?.toLowerCase()) throw new LauncherError('INVALID_INPUT', { details: 'the host is always an operator' })
    // Anybody can come with an unconfirmed nickname: the rights would go to whoever types it next.
    if (on && !this.peers.some((p) => p.nickname === nickname && p.verified)) throw new LauncherError('INVALID_INPUT', { details: 'the nickname is not confirmed by MC World' })
    if (on && !this.d.server.state().players.includes(nickname)) throw new LauncherError('INVALID_INPUT', { details: 'the player is not in the game' })
    if (!(await this.d.server.setOperator(nickname, on))) throw new LauncherError('UNKNOWN', { details: 'the server did not change ops.json' })
    this.d.logger.info('operator rights changed', { nickname, on })
    return this.publish()
  }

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
      id: s.id, name: s.name, version: s.config.version, type: s.config.type, features: s.features, status: s.status === 'preparing' ? 'starting' : s.status, players: s.players, maxPlayers: s.config.maxPlayers,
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
    if (this.worldBusy.has(id) || saved.restoring) throw new LauncherError('SERVER_BUSY')
    if (this.mobs.busy === id || (this.active === id && (this.asking() || this.d.server.isActive()))) throw new LauncherError('ALREADY_RUNNING')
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
    const room = await this.d.coordinator.createRoom({ name: saved.name, version: saved.config.version, type: saved.config.type === 'fabric' ? 'fabric' : 'vanilla', hostNickname: nickname }).catch((e: unknown) => {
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
    if (this.mobs.busy) throw new LauncherError('ALREADY_RUNNING')
    const { ready } = await this.begin(id, featuresOf(this.saved(id)), undefined, this.saved(id).change && (() => this.mobs.whole(id)), true)
    // The controller's state carries the error.
    void ready.then((port) => this.open(id, port), () => undefined)
    return this.publish()
  }

  /** What must be done `first`, the room, then the server; `ready` — when it works. `update` — not while the world is being changed. */
  private async begin(id: string, features: HostedFeature[], spawned?: (pid: number) => void, first?: () => Promise<void>, update = false): Promise<{ ready: Promise<number> }> {
    const saved = this.saved(id)
    // One at a time: two servers would share the memory meant for one.
    if (this.asking() || this.d.server.isActive()) throw new LauncherError('ALREADY_RUNNING')
    if (this.closing) throw new LauncherError('CANCELLED')
    if (this.worldBusy.has(id)) throw new LauncherError('SERVER_BUSY')
    this.d.beforeStart?.()
    const launch = { asking: true, cancelled: false }
    this.launch = launch
    this.active = id
    this.hostError = undefined
    this.culprit = null
    this.publish()
    try {
      if (first) await first()
      if (saved.restoring) await this.withRestoring(id)
      // Everything the owner has decided about the plugins and mods meanwhile, as a whole.
      await this.settleAddons(id)
      await this.ensureRoom(id)
      if (!launch.cancelled) await this.crown(id)
      // Stopped, removed or closed while the coordinator was answering: nothing may start behind the back of the player.
      if (launch.cancelled) throw new LauncherError('CANCELLED')
    } catch (e) {
      launch.asking = false
      if (!launch.cancelled) this.hostError = toPublicError(e)
      this.publish()
      throw e
    }
    launch.asking = false
    this.configsChanged.delete(id)
    const ready = this.d.server.start(join(this.d.serversDir, id), saved.config, features, spawned, update ? (progress, signal) => this.updateAddons(id, progress, signal) : undefined)
    ready.catch(() => undefined)
    this.publish()
    return { ready }
  }

  /** The friends may come: the server works and nobody has stopped it meanwhile. */
  private open(id: string, port: number): void {
    if (this.launch?.cancelled || this.active !== id) return
    const saved = this.saved(id)
    this.d.logger.info('friends room going online', { code: saved.code })
    this.guarded = this.d.nickname()
    void this.d.net.send({ t: 'host-start', coordinatorUrl: this.url, code: saved.code!, hostToken: saved.hostToken!, serverPort: port, serverDir: join(this.d.serversDir, id), hostNickname: this.guarded, mobPack: featuresOf(saved).includes('mobs'), onlyCandidates: this.d.onlyCandidates })
    void this.tellMods(id, saved.code!)
    // Later the list may already have what waits for the next start.
    const server = this.addonServer(id)
    this.running = server ? this.d.addons.fromCatalog(server).catch((e: unknown) => {
      this.d.logger.warn('could not read the mods of the server', { error: String(e) })
      return []
    }) : Promise.resolve([])
    this.followNickname()
    if (this.awaited !== id) return
    this.awaited = null
    void this.join(id, port).catch((e: unknown) => this.d.logger.warn('could not join the own server after its start', { error: String(e) }))
  }

  /** Friends' launchers ask for the mods before they start the game. */
  private async tellMods(id: string, code: string): Promise<void> {
    let mods: string | null = null
    try {
      const server = this.addonServer(id), list = server && await this.d.addons.forFriends(server)
      if (list) mods = writeFriendMods(list)
    } catch (e) {
      this.d.logger.warn('could not make the list of mods for friends', { error: String(e) })
    }
    if (this.active === id && !this.launch?.cancelled) await this.d.net.send({ t: 'host-mods', code, mods }).catch(() => undefined)
  }

  /** The server whose support of mobs is being added now. */
  get changing(): string | null { return this.mobs.busy }

  mobSupport(id: string): MobSupportState { return this.mobs.state(id) }

  enableMobs(id: string, then: 'running' | 'stopped', evenWithPlayers: boolean): MobSupportState {
    this.saved(id)
    if (this.closing) throw new LauncherError('CANCELLED')
    if (this.addonsBusy.has(id) || this.saved(id).restoring || this.asking() || (this.d.server.isActive() && this.active !== id)) throw new LauncherError('ALREADY_RUNNING')
    this.d.beforeStart?.()
    return this.mobs.enable(id, then, evenWithPlayers)
  }

  /** Once after the launch: puts back the worlds that the previous launcher left half changed. */
  recover(): void {
    this.mobs.recover()
    for (const { id } of this.savedServers()) void this.tidy(id).catch((e: unknown) => this.d.logger.error('could not finish the copy of a world', { error: String(e) }))
    void this.lookAtAllAddons()
  }

  async stopServer(id = this.active): Promise<FriendsState> {
    if (id !== null && this.savedServers().some((s) => s.id === id)) await this.mobs.cancel(id)
    if (id !== null && id === this.active) await this.halt()
    return this.publish()
  }

  /** The same server once more, with everything that has changed. */
  async restartServer(id: string): Promise<FriendsState> {
    if (this.active !== id || this.d.server.state().status !== 'running' || this.mobs.busy) throw new LauncherError('INVALID_INPUT', { details: 'the server is not running' })
    await this.stopServer(id)
    return this.startServer(id)
  }

  private async halt(): Promise<void> {
    if (this.launch) this.launch.cancelled = true
    this.awaited = null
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

  /** Joins the own server. One that does not work yet is started, and the game follows when it is ready; the state tells how it goes. */
  async playOwn(id: string): Promise<void> {
    this.saved(id)
    const { status, port } = this.d.server.state()
    if (id === this.active && status === 'running' && port) return this.join(id, port)
    if (!this.d.nickname()) throw new LauncherError('NICKNAME_REQUIRED')
    const starting = id === this.active && (this.asking() || status === 'preparing' || status === 'starting')
    this.awaited = id
    if (starting) return
    await this.startServer(id).catch((e: unknown) => {
      this.awaited = null
      throw e
    })
  }

  private async join(id: string, port: number): Promise<void> {
    this.playingOn = null
    const own = await this.running
    const server = this.saved(id)
    await this.d.play({ host: '127.0.0.1', port }, server.config.version, { key: `own:${id}`, mods: [], ...(own.length ? { own } : {}) }, server.name)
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
    void this.lookAtAllAddons()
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

  /** What the host says the game needs; null — an older launcher that says nothing. */
  private async askMods(code: string, signal: AbortSignal): Promise<FriendMod[] | null> {
    const id = this.nextId++
    const text = await new Promise<string | null>((resolve, reject) => {
      this.asked.set(id, resolve)
      signal.addEventListener('abort', () => resolve(null), { once: true })
      void this.d.net.send({ t: 'guest-mods', id, code }).catch(reject)
    }).finally(() => this.asked.delete(id))
    return text === null ? null : readFriendMods(text)
  }

  private setMods(code: string, mods: FriendModsState | null): void {
    if (mods) this.joinMods.set(code, mods)
    else if (!this.joinMods.delete(code)) return
    this.publish()
  }

  /**
   * Puts in place what the server needs; null — not now: the state says why. `without` — the mods Modrinth does not know and the player goes
   * without.
   */
  private async prepareMods({ code, version, type }: SavedFriend, without: readonly string[], signal: AbortSignal): Promise<FriendMod[] | null> {
    if (type !== 'fabric') return []
    this.setMods(code, { state: 'checking' })
    let shown = -1
    const installing = (done: number, total: number): void => {
      const percent = Math.floor((done / Math.max(total, 1)) * 100)
      if (percent === shown || signal.aborted) return
      shown = percent
      this.setMods(code, { state: 'installing', done, total })
    }
    try {
      // Before the comparison: the game must start with exactly what was compared.
      await this.d.updateMods(version, { signal, progress: (fraction) => installing(fraction, 1) })
      signal.throwIfAborted()
      shown = -1
      this.setMods(code, { state: 'checking' })
      const list = await this.askMods(code, signal)
      signal.throwIfAborted()
      if (!list) {
        this.setMods(code, null)
        return []
      }
      const { unknown } = await this.d.mods.compare(version, list)
      signal.throwIfAborted()
      if (unknown.some((mod) => !without.includes(mod.id))) {
        this.setMods(code, { state: 'unknown', mods: unknown.map(({ id, name }) => ({ id, name })) })
        return null
      }
      const mods = list.filter((mod) => !unknown.includes(mod)), { add, replaced } = await this.d.mods.compare(version, mods)
      await this.d.mods.install(add, installing, signal)
      signal.throwIfAborted()
      this.d.logger.info('mods for the server of a friend are ready', { code, added: add.map((mod) => `${mod.id} ${mod.version}`), replaced, without })
      this.setMods(code, { state: 'ready', replaced })
      return mods
    } catch (e) {
      if (signal.aborted) this.setMods(code, null)
      else {
        const error = modsError(e)
        this.d.logger.warn('could not get the mods for the server of a friend', { code, error: error.code, details: error.details })
        this.setMods(code, { state: 'failed', error })
      }
      return null
    }
  }

  disconnect(code: string): void {
    if (this.preparing?.code === code) this.preparing.abort.abort()
    this.setMods(code, null)
    if (!this.connections.has(code)) return
    this.connections.delete(code)
    void this.d.net.send({ t: 'guest-close', code })
    this.publish()
  }

  /** The connection or the mods for a game on a friend's server are on their way. */
  get gettingReady(): boolean { return this.preparing !== null }

  async playFriend(code: string, without: readonly string[] = []): Promise<void> {
    const friend = this.savedFriends().find((f) => f.code === code)
    if (!friend) throw new LauncherError('INVITE_NOT_FOUND')
    if (this.preparing) throw new LauncherError('ALREADY_RUNNING')
    const abort = new AbortController()
    this.preparing = { code, abort }
    try {
      await this.connect(code)
      if (abort.signal.aborted) return
      const mods = await this.prepareMods(friend, without, abort.signal)
      if (!mods) return
      // Still the same connection, or a new one when it was lost during a long download.
      const port = await this.connect(code)
      if (abort.signal.aborted) return
      this.playingOn = code
      await this.d.play({ host: '127.0.0.1', port }, friend.version, { key: `friend:${code}`, mods, ...(friend.type === 'fabric' ? { updated: true as const } : {}) }, friend.name).catch((e: unknown) => {
        this.playingOn = null
        throw e
      })
    } finally {
      this.preparing = null
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true
    this.mobs.close()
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
    if (e.t === 'guest-mods') {
      this.asked.get(e.id)?.(e.mods)
      return
    }
    if (e.t === 'guest-lost') {
      if (!this.connections.has(e.code)) return
      this.connections.set(e.code, { state: 'failed', error: publicError('P2P_FAILED'), reason: e.reason })
      this.publish()
    }
  }
}
