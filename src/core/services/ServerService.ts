import { EMPTY_SERVER_LIST_STATE, serverAddress } from '@shared/servers'
import type { LauncherServer, ServerJoinState, ServerList, ServerListState, ServerStatus } from '@shared/servers'
import type { Unsubscribe } from '@shared/ipc'
import type { Clock, KeyValueStore, Logger, ServerListSource, ServersDatFile } from '../ports'
import type { ServerService } from './types'
import { waitForServer } from './waitForServer'
import type { ServerWakeResult, ServerWakeSource } from './waitForServer'

export interface CachedServerList {
  /** Epoch ms of the network fetch that produced `list`. */
  fetchedAt: number
  list: ServerList
}

/** The last good list (`cache/servers.json`), so the Servers section and servers.dat work without internet. */
export interface ServerListCache {
  read(): Promise<CachedServerList | undefined>
  write(entry: CachedServerList): Promise<void>
}

export interface ServerServiceDeps {
  source: ServerListSource
  cache: ServerListCache
  file: Pick<ServersDatFile, 'sync'>
  store: KeyValueStore
  clock: Clock
  logger: Logger
  wakeSource?: ServerWakeSource
}

/** Per game folder: the servers.dat addresses this launcher wrote (to remove them when the site drops a server). */
const MANAGED_KEY = 'managedServers'
const ONLINE_LIST_MAX_AGE_MS = 30_000
/** The site caches the list for up to this long; a live status answer younger than that beats the list's copy. */
const LIST_CACHE_MS = 60_000

/**
 * MC-World servers (item #61): the list from the site with a saved copy for offline starts, and the game's Multiplayer
 * list (servers.dat) kept in step with it before every launch.
 */
export class ServerServiceImpl implements ServerService {
  private current: ServerListState = EMPTY_SERVER_LIST_STATE
  private readonly listeners = new Set<(s: ServerListState) => void>()
  private inflight: Promise<ServerListState> | undefined
  private statusInflight: Promise<void> | undefined
  /** Per server id: epoch ms of the last live (no-store) status answer. */
  private readonly liveAt = new Map<string, number>()
  private cacheLoaded: Promise<void> | undefined

  constructor(private readonly d: ServerServiceDeps) {}

  state(): ServerListState {
    return this.current
  }

  onChange(cb: (state: ServerListState) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  find(id: string): LauncherServer | undefined {
    return this.current.servers.find((s) => s.id === id)
  }

  async prepareJoin(server: LauncherServer, signal: AbortSignal): Promise<ServerWakeResult> {
    const { wakeSource, clock, logger } = this.d
    const { source, failed, fetchedAt } = this.current
    const startedAt = clock.now()
    const freshList = source === 'network' && !failed && fetchedAt !== null && startedAt - fetchedAt < ONLINE_LIST_MAX_AGE_MS
    if (!wakeSource || (server.status === 'online' && freshList)) {
      if (this.current.join) this.set({ ...this.current, join: undefined })
      return 'online'
    }

    this.set({ ...this.current, join: { kind: 'waking', id: server.id, startedAt } })
    const result = await waitForServer(
      wakeSource,
      server.id,
      server.status === 'online',
      signal,
      ({ status, players }) => this.applyLive(server.id, status, players),
      () => clock.now(),
      (error) => logger.warn('server wake API unavailable', { id: server.id, error: String(error) }),
    )
    const join: ServerJoinState | undefined =
      result === 'timeout' || result === 'fallback' ? { kind: result, id: server.id } : undefined
    this.set({ ...this.current, join })
    logger.info('server wake finished', { id: server.id, result, elapsedMs: clock.now() - startedAt })
    return result
  }

  /** Fetch the list now (one request serves concurrent callers). On failure the saved list stays, marked `failed`. */
  refresh(): Promise<ServerListState> {
    this.inflight ??= this.fetchOnce().finally(() => {
      this.inflight = undefined
    })
    return this.inflight
  }

  /**
   * Ask the site for the live status and player count of every listed server (the no-store status endpoint, not the
   * cached list). A server being woken is skipped: the wake loop already polls it. A failed request keeps the last value
   * quietly. One round serves concurrent callers. Never rejects.
   */
  refreshStatuses(): Promise<void> {
    this.statusInflight ??= this.fetchStatuses().finally(() => {
      this.statusInflight = undefined
    })
    return this.statusInflight
  }

  /**
   * Write the current list into `<gameDir>/servers.dat`. Without any list (never fetched, no saved copy) the file is not
   * touched: an empty list there would remove our servers only because the site was unreachable.
   */
  async syncGameDir(gameDir: string): Promise<void> {
    await this.loadCache()
    if (this.current.source === null) {
      this.d.logger.info('no server list yet; servers.dat left as it is')
      return
    }
    const managedAll = this.managedMap()
    const wanted = this.current.servers.map((s) => ({ name: s.name, ip: serverAddress(s) }))
    const { managed, changed } = await this.d.file.sync(gameDir, wanted, managedAll[gameDir] ?? [])
    this.d.store.set(MANAGED_KEY, { ...managedAll, [gameDir]: managed })
    if (changed) this.d.logger.info('servers.dat updated', { servers: managed.length })
  }

  /** Addresses that are not the player's own servers: the current list and what the launcher wrote into this folder before. */
  reservedAddresses(gameDir: string): string[] {
    return [...this.current.servers.map(serverAddress), ...(this.managedMap()[gameDir] ?? [])]
  }

  private managedMap(): Record<string, string[]> {
    const raw = this.d.store.get<unknown>(MANAGED_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Record<string, string[]> = {}
    for (const [dir, list] of Object.entries(raw as Record<string, unknown>)) {
      if (Array.isArray(list)) out[dir] = list.filter((x): x is string => typeof x === 'string')
    }
    return out
  }

  private set(next: ServerListState): void {
    this.current = next
    for (const cb of [...this.listeners]) cb(next)
  }

  /** The saved copy, once, so the section is filled right away while the request is still running. */
  private loadCache(): Promise<void> {
    this.cacheLoaded ??= this.d.cache
      .read()
      .catch(() => undefined)
      .then((cached) => {
        if (cached && this.current.source === null) this.set({ ...this.current, servers: cached.list.servers, source: 'cache', fetchedAt: cached.fetchedAt })
      })
    return this.cacheLoaded
  }

  private applyLive(id: string, status: ServerStatus, players: LauncherServer['players']): void {
    this.liveAt.set(id, this.d.clock.now())
    const item = this.current.servers.find((s) => s.id === id)
    if (!item || (item.status === status && samePlayers(item.players, players))) return
    this.set({ ...this.current, servers: this.current.servers.map((s) => (s.id === id ? { ...s, status, players } : s)) })
  }

  /** A fresh list keeps live status and players newer than what the site's list cache can hold. */
  private keepLive(servers: LauncherServer[], requestedAt: number): LauncherServer[] {
    return servers.map((s) => {
      const at = this.liveAt.get(s.id)
      const old = this.current.servers.find((c) => c.id === s.id)
      return at !== undefined && old && at > requestedAt - LIST_CACHE_MS ? { ...s, status: old.status, players: old.players } : s
    })
  }

  private async fetchStatuses(): Promise<void> {
    const { wakeSource, logger } = this.d
    if (!wakeSource) return
    const skip = () => (this.current.join?.kind === 'waking' ? this.current.join.id : undefined)
    const ids = this.current.servers.map((s) => s.id).filter((id) => id !== skip())
    let failures = 0
    await Promise.all(ids.map(async (id) => {
      try {
        const { status, players } = await wakeSource.status(id, new AbortController().signal)
        // The list may have changed, or a wake started, while the request was in flight.
        if (id === skip() || !this.current.servers.some((s) => s.id === id)) return
        this.applyLive(id, status, players)
      } catch {
        failures++
      }
    }))
    if (failures > 0) logger.info('server status refresh: some requests failed', { failures, servers: ids.length })
  }

  private async fetchOnce(): Promise<ServerListState> {
    await this.loadCache()
    this.set({ ...this.current, loading: true })
    const requestedAt = this.d.clock.now()
    try {
      const list = await this.d.source.fetch()
      const fetchedAt = this.d.clock.now()
      await this.d.cache.write({ fetchedAt, list }).catch((e: unknown) => this.d.logger.warn('could not save the server list', { error: String(e) }))
      this.set({ ...this.current, servers: this.keepLive(list.servers, requestedAt), source: 'network', fetchedAt, loading: false, failed: false })
    } catch (e) {
      this.d.logger.warn('server list fetch failed', { error: e instanceof Error ? e.message : String(e) })
      this.set({ ...this.current, loading: false, failed: true })
    }
    return this.current
  }
}

function samePlayers(a: LauncherServer['players'], b: LauncherServer['players']): boolean {
  return a === b || (a !== null && b !== null && a.online === b.online && a.max === b.max)
}
