import { LauncherError } from '@shared/errors'
import type { Unsubscribe } from '@shared/ipc'
import { EMPTY_EXTERNAL_STATE, EXTERNAL_STATUS_INTERVAL_MS, MAX_EXTERNAL_SERVERS, externalNameSchema } from '@shared/externalServers'
import type { ExternalServer, ExternalServersState } from '@shared/externalServers'
import { protocolOf, usesQuickPlay, versionForServer } from '@shared/protocolVersions'
import { isLoopback, parseServerAddress, splitAddress } from '@shared/servers'
import type { JoinTarget } from '@shared/servers'
import { MINECRAFT_VERSION_ID } from '@shared/versions'
import type { Clock, KeyValueStore, Logger, ServerPing, ServersDatEdit, ServersDatEntry, ServersDatFile, ServersDatItem } from '../ports'

const STORE_KEY = 'externalServers'
/** Questions sent at the same time. */
const PARALLEL_PINGS = 6
/** Play does not ask again when the last answer is younger. */
const FRESH_MS = 30_000

/** What the launcher and one game folder have not agreed on yet, and what they had agreed on. Addresses. */
export interface FolderState {
  /** Servers added in the launcher that were in the list after the last change: one missing since then was removed in the game. */
  written: string[]
  /** Removed in the launcher while the file could not be changed. */
  removed: string[]
  /** Renamed in the launcher while the file could not be changed. */
  renamed: Record<string, string>
}

interface Known {
  /** The version chosen by the player. */
  version?: string
  playedAt?: number
  /** What the server ran when it answered last, to start the right version while it is asleep. */
  lastVersion?: string
  /** It let this player in. */
  joined?: true
  /** The game tried to connect the last time and did not get in. */
  refused?: true
}

interface Saved {
  /** Added in the launcher: these follow the player to another game folder. The rest of the list lives only in the game's file. */
  own: ServersDatEntry[]
  known: Record<string, Known>
  folders: Record<string, FolderState>
}

const EMPTY_FOLDER: FolderState = { written: [], removed: [], renamed: {} }

/** The game's log line right before it opens the connection. Why a server refused is only on the game's screen. */
const CONNECTING = /\bConnecting to \S+, \d+/

const nameOf = (raw: string, address: string): string => externalNameSchema.safeParse(raw).data ?? address

/**
 * Brings the launcher's servers and the game's list together (pure). The game's file is the truth about everything the player did in the game;
 * `folder` says what the launcher did since.
 *
 * - Removed in the launcher: its entries go away. Removed in the game: a server added in the launcher is forgotten by it as well.
 * - Added in the launcher: it goes to the end of the list. No file at all (a new folder) is not a removal: the servers are written again.
 * - `reserved` (MC World's own servers) is the business of `mergeServersDat`; such addresses are not touched here.
 */
export function reconcile(items: readonly ServersDatItem[] | null, own: readonly ServersDatEntry[], folder: FolderState, reserved: ReadonlySet<string>): { edit: ServersDatEdit; own: ServersDatEntry[]; folder: FolderState } {
  const free = (address: string): boolean => !reserved.has(address)
  const shown = new Map<string, ServersDatItem>()
  const present = new Set<string>()
  for (const item of items ?? []) {
    if (item.address === null) continue
    present.add(item.address)
    if (!item.hidden && !shown.has(item.address)) shown.set(item.address, item)
  }
  const removed = new Set(folder.removed.filter(free))
  const written = new Set(items ? folder.written.filter(free) : [])
  const kept = own
    .filter(({ ip }) => !removed.has(ip) && !(written.has(ip) && !shown.has(ip)))
    .map((server) => {
      const inGame = shown.get(server.ip)
      return inGame && free(server.ip) ? { ...server, name: folder.renamed[server.ip] ?? nameOf(inGame.name, server.ip) } : server
    })
  const mine = new Set(kept.map(({ ip }) => ip))
  for (const address of written) if (shown.has(address) && !mine.has(address)) removed.add(address)
  return {
    edit: {
      remove: [...removed].filter((address) => present.has(address)),
      rename: new Map(Object.entries(folder.renamed).filter(([address]) => free(address) && shown.has(address) && !removed.has(address))),
      add: kept.filter(({ ip }) => free(ip) && !shown.has(ip)),
    },
    own: kept,
    folder: { written: [...mine].filter(free), removed: [], renamed: {} },
  }
}

export interface ExternalServersDeps {
  store: KeyValueStore
  file: Pick<ServersDatFile, 'edit'>
  ping(address: string, protocol: number): Promise<ServerPing>
  /** Every release the launcher can start, newest first. */
  releases(): Promise<string[]>
  selectedVersion(): string
  /** Throws when the folder must not be used. */
  gameDir(): string
  /** Addresses of MC World's own servers, the ones it wrote into this folder before included. */
  reserved(gameDir: string): string[]
  /** The game may be holding its list in memory and would write over a change. */
  gameActive(): boolean
  /** Starts the game on `version` and joins `target`; the selected version stays. */
  play(target: JoinTarget, version: string): Promise<void>
  clock: Clock
  logger: Logger
}

interface Answer {
  at: number
  /** The protocol the question was asked with. */
  asked: number
  ping: ServerPing | null
}

/** Third-party servers: the player's own part of the game's Multiplayer list, the servers added in the launcher, and what they answer. */
export class ExternalServers {
  private readonly listeners = new Set<(s: ExternalServersState) => void>()
  private readonly answers = new Map<string, Answer>()
  private readonly asking = new Map<string, Promise<void>>()
  private items: ServersDatItem[] | null = null
  /** The folder `items` were read from. */
  private readFrom: string | null = null
  private failed = false
  private releases: string[] = []
  private joining: string | null = null
  /** The latest start: where the game was told to connect. */
  private started: { address: string; target: JoinTarget; tried: boolean } | null = null
  private syncing: Promise<unknown> = Promise.resolve()
  private current: ExternalServersState = EMPTY_EXTERNAL_STATE

  constructor(private readonly d: ExternalServersDeps) {}

  state(): ExternalServersState {
    return this.current
  }

  onChange(cb: (s: ExternalServersState) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  // --- saved ------------------------------------------------------------------------------------------------------

  private saved(): Saved {
    const raw = this.d.store.get<Partial<Saved>>(STORE_KEY)
    const record = <T>(value: unknown): Record<string, T> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, T>) : {})
    const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [])
    return {
      own: (Array.isArray(raw?.own) ? raw.own : []).filter((s) => typeof s?.name === 'string' && typeof s.ip === 'string' && parseServerAddress(s.ip) === s.ip),
      known: record<Known>(raw?.known),
      folders: Object.fromEntries(Object.entries(record<Partial<FolderState>>(raw?.folders)).map(([dir, f]) => [dir, {
        written: strings(f?.written), removed: strings(f?.removed),
        renamed: Object.fromEntries(Object.entries(record<unknown>(f?.renamed)).filter((e): e is [string, string] => typeof e[1] === 'string')),
      }])),
    }
  }

  private save(patch: Partial<Saved>): void {
    this.d.store.set(STORE_KEY, { ...this.saved(), ...patch })
  }

  private know(address: string, patch: { [K in keyof Known]: Known[K] | undefined }): void {
    const { known } = this.saved()
    // The config store refuses undefined values.
    const next = Object.fromEntries(Object.entries({ ...known[address], ...patch }).filter(([, value]) => value !== undefined)) as Known
    if (JSON.stringify(next) !== JSON.stringify(known[address] ?? {})) this.save({ known: { ...known, [address]: next } })
  }

  private folder(saved = this.saved()): FolderState {
    return (this.readFrom !== null && saved.folders[this.readFrom]) || EMPTY_FOLDER
  }

  private saveFolder(patch: Partial<FolderState>): void {
    if (this.readFrom === null) return
    const saved = this.saved()
    this.save({ folders: { ...saved.folders, [this.readFrom]: { ...this.folder(saved), ...patch } } })
  }

  // --- the list ---------------------------------------------------------------------------------------------------

  private list(saved: Saved): { address: string; name: string; icon: string | null }[] {
    const folder = this.folder(saved)
    const own = new Map(saved.own.map((s) => [s.ip, s.name]))
    const skip = new Set([...(this.readFrom === null ? [] : this.d.reserved(this.readFrom)), ...folder.removed])
    const out = new Map<string, { address: string; name: string; icon: string | null }>()
    for (const { address, name, hidden, icon } of this.items ?? []) {
      if (address === null || hidden || skip.has(address) || out.has(address)) continue
      // A server on this computer is an own one or the way to a friend, unless the player typed the address in the launcher.
      if (isLoopback(address) && !own.has(address)) continue
      out.set(address, { address, name: folder.renamed[address] ?? nameOf(name, address), icon })
    }
    for (const [address, name] of own) if (!skip.has(address) && !out.has(address)) out.set(address, { address, name, icon: null })
    const playedAt = (address: string): number => saved.known[address]?.playedAt ?? 0
    return [...out.values()].slice(0, MAX_EXTERNAL_SERVERS * 2).sort((a, b) => playedAt(b.address) - playedAt(a.address))
  }

  private autoVersion(address: string): string | null {
    const answer = this.answers.get(address)
    if (!answer?.ping) return null
    return versionForServer({ protocol: answer.ping.protocol, name: answer.ping.versionName, asked: answer.asked }, this.releases, this.d.selectedVersion())
  }

  /** Something the list depends on has changed. */
  readonly publish = (): ExternalServersState => {
    const saved = this.saved()
    const servers = this.list(saved).map(({ address, name, icon }): ExternalServer => {
      const answer = this.answers.get(address), known = saved.known[address], ping = answer?.ping
      const autoVersion = this.autoVersion(address) ?? known?.lastVersion ?? null
      return {
        address, name, status: !answer ? 'checking' : ping ? 'online' : 'offline',
        version: known?.version ?? autoVersion, autoVersion, pinned: known?.version !== undefined,
        players: ping?.players ?? null, icon: ping?.icon ?? icon,
        checksLicense: ping?.checksLicense ?? false, refused: known?.refused ?? false,
        joining: this.joining === address,
      }
    })
    const next = { servers, loading: this.readFrom === null && !this.failed, failed: this.failed }
    if (JSON.stringify(next) !== JSON.stringify(this.current)) {
      this.current = next
      for (const cb of [...this.listeners]) cb(next)
    }
    return next
  }

  /**
   * Reads the game's list and brings it together with the launcher's servers. While the game runs the file is only read, unless
   * `beforeLaunch` says that this is the last moment before its start. Never rejects: without the file the launcher's servers are still there.
   */
  sync(beforeLaunch = false): Promise<void> {
    return this.inTurn(() => this.syncNow(beforeLaunch))
  }

  /** The saved list and the file change together, one change at a time. */
  private inTurn(work: () => Promise<void>): Promise<void> {
    const run = this.syncing.then(work)
    this.syncing = run.catch(() => undefined)
    return run
  }

  private async syncNow(beforeLaunch = false): Promise<void> {
    let dir: string | null = null
    try {
      const folder = (dir = this.d.gameDir())
      let next: ReturnType<typeof reconcile> | undefined
      this.items = await this.d.file.edit(folder, (items) => {
        if (this.d.gameActive() && !beforeLaunch) return null
        const saved = this.saved()
        next = reconcile(items, saved.own, saved.folders[folder] ?? EMPTY_FOLDER, new Set(this.d.reserved(folder)))
        return next.edit
      })
      this.readFrom = folder
      this.failed = false
      if (next) this.save({ own: next.own, folders: { ...this.saved().folders, [folder]: next.folder } })
    } catch (e) {
      if (dir === null || dir !== this.readFrom) {
        this.items = null
        this.readFrom = null
      }
      this.failed = true
      this.d.logger.warn('could not bring the server lists together', { error: e instanceof Error ? e.message : String(e) })
    }
    this.publish()
  }

  private find(address: string): ExternalServer {
    const server = this.current.servers.find((s) => s.address === address)
    if (!server) throw new LauncherError('INVALID_INPUT', { details: 'no such server' })
    return server
  }

  async add(text: string): Promise<ExternalServersState> {
    const address = parseServerAddress(text)
    if (!address) throw new LauncherError('SERVER_ADDRESS_INVALID')
    await this.inTurn(async () => {
      const { own } = this.saved(), folder = this.folder()
      const reserved = this.readFrom !== null && this.d.reserved(this.readFrom).includes(address)
      if (reserved || this.current.servers.some((s) => s.address === address)) throw new LauncherError('SERVER_EXISTS')
      if (own.length >= MAX_EXTERNAL_SERVERS) throw new LauncherError('INVALID_INPUT', { details: 'too many servers' })
      this.saveFolder({ removed: folder.removed.filter((a) => a !== address) })
      this.save({ own: [...own.filter((s) => s.ip !== address), { name: address, ip: address }] })
      await this.syncNow()
    })
    this.d.logger.info('external server added')
    void this.ask(address)
    return this.current
  }

  /** `version` null: chosen by the launcher. */
  async update(address: string, name: string, version: string | null): Promise<ExternalServersState> {
    if (version !== null && !MINECRAFT_VERSION_ID.test(version)) throw new LauncherError('INVALID_INPUT')
    await this.inTurn(async () => {
      const before = this.find(address)
      this.know(address, { version: version ?? undefined })
      if (name !== before.name) {
        const saved = this.saved()
        const folders = Object.fromEntries(Object.entries(saved.folders).map(([dir, f]) =>
          [dir, f.written.includes(address) ? { ...f, renamed: { ...f.renamed, [address]: name } } : f]))
        this.save({ own: saved.own.map((s) => (s.ip === address ? { ...s, name } : s)), folders })
        this.saveFolder({ renamed: { ...this.folder().renamed, [address]: name } })
      }
      await this.syncNow()
    })
    return this.current
  }

  /** Out of the launcher and out of the game's list: now, or when the running game ends. */
  async remove(address: string): Promise<ExternalServersState> {
    await this.inTurn(async () => {
      this.find(address)
      const { own, known } = this.saved(), { removed, renamed } = this.folder()
      this.save({
        own: own.filter((s) => s.ip !== address),
        known: Object.fromEntries(Object.entries(known).filter(([a]) => a !== address)),
      })
      this.saveFolder({ removed: [...new Set([...removed, address])], renamed: Object.fromEntries(Object.entries(renamed).filter(([a]) => a !== address)) })
      this.answers.delete(address)
      await this.syncNow()
    })
    this.d.logger.info('external server removed')
    return this.current
  }

  // --- status -----------------------------------------------------------------------------------------------------

  /** Reads the list again and asks the servers; `force` asks even those that answered lately. Never rejects. */
  async refresh(force: boolean): Promise<ExternalServersState> {
    await this.sync()
    await this.loadReleases()
    const due = this.d.clock.now() - EXTERNAL_STATUS_INTERVAL_MS * 0.75
    const queue = this.current.servers.map((s) => s.address).filter((a) => force || (this.answers.get(a)?.at ?? 0) <= due)
    await Promise.all(Array.from({ length: PARALLEL_PINGS }, async () => {
      for (let address = queue.shift(); address !== undefined; address = queue.shift()) await this.ask(address)
    }))
    return this.publish()
  }

  private async loadReleases(): Promise<void> {
    this.releases = await this.d.releases().catch(() => this.releases)
  }

  private ask(address: string): Promise<void> {
    const running = this.asking.get(address)
    if (running) return running
    const asked = protocolOf(this.d.selectedVersion()) ?? -1
    const run = (async () => {
      if (this.releases.length === 0) await this.loadReleases()
      const ping = await this.d.ping(address, asked).catch(() => null)
      if (!this.current.servers.some((s) => s.address === address)) return // removed meanwhile
      this.answers.set(address, { at: this.d.clock.now(), asked, ping })
      const version = this.autoVersion(address)
      if (version) this.know(address, { lastVersion: version })
      this.publish()
    })().finally(() => this.asking.delete(address))
    this.asking.set(address, run)
    return run
  }

  // --- playing ----------------------------------------------------------------------------------------------------

  /** One click: asks the server what it runs now, then starts that version. A silent server is tried with what is known about it. */
  async play(address: string): Promise<void> {
    this.find(address)
    if (this.joining !== null || this.d.gameActive()) throw new LauncherError('ALREADY_RUNNING')
    this.joining = address
    this.publish()
    try {
      const answer = this.answers.get(address)
      const fresh = answer?.ping && this.d.clock.now() - answer.at < FRESH_MS && answer.asked === (protocolOf(this.d.selectedVersion()) ?? -1)
      if (!fresh) await this.ask(address)
      const version = this.find(address).version ?? this.d.selectedVersion()
      const target = usesQuickPlay(version) ? splitAddress(address) : (this.answers.get(address)?.ping?.target ?? splitAddress(address))
      this.started = { address, target, tried: false }
      await this.d.play(target, version)
      this.know(address, { playedAt: this.d.clock.now(), refused: undefined })
    } finally {
      this.joining = null
      this.publish()
    }
  }

  /** `join`: where this game was told to connect. */
  gameLine(line: string, join: JoinTarget | undefined): void {
    const { started } = this
    if (started && join && started.target.host === join.host && started.target.port === join.port && CONNECTING.test(line)) started.tried = true
  }

  /**
   * What the game wrote about its joins (1.20+; older versions write nothing, so nothing is said about them). A server that let the
   * player in before had another reason this time, and the game has shown it; the licence is a reason only for the others.
   */
  gameJoined(joined: ReadonlySet<string>): void {
    const { started } = this
    this.started = null
    if (!started) return
    const { address, tried } = started
    if (!this.current.servers.some((s) => s.address === address)) return
    if (joined.has(address)) this.know(address, { joined: true, refused: undefined })
    else if (tried && (this.answers.get(address)?.ping?.checksLicense || !this.saved().known[address]?.joined)) this.know(address, { refused: true })
    this.publish()
  }

  /** The game has ended: it no longer holds the list, and it may have changed it. */
  gameEnded(): void {
    void this.sync()
  }
}
