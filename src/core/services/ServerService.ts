import { EMPTY_SERVER_LIST_STATE, serverAddress } from '@shared/servers'
import type { LauncherServer, ServerJoinState, ServerList, ServerListState } from '@shared/servers'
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
  file: ServersDatFile
  store: KeyValueStore
  clock: Clock
  logger: Logger
  wakeSource?: ServerWakeSource
}

/** Per game folder: the servers.dat addresses this launcher wrote (to remove them when the site drops a server). */
const MANAGED_KEY = 'managedServers'
const ONLINE_LIST_MAX_AGE_MS = 30_000

/**
 * MC-World servers (item #61): the list from the site with a saved copy for offline starts, and the game's Multiplayer
 * list (servers.dat) kept in step with it before every launch.
 */
export class ServerServiceImpl implements ServerService {
  private current: ServerListState = EMPTY_SERVER_LIST_STATE
  private readonly listeners = new Set<(s: ServerListState) => void>()
  private inflight: Promise<ServerListState> | undefined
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
      ({ status, players }) => this.set({
        ...this.current,
        servers: this.current.servers.map((item) => item.id === server.id ? { ...item, status, players } : item),
      }),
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

  private async fetchOnce(): Promise<ServerListState> {
    await this.loadCache()
    this.set({ ...this.current, loading: true })
    try {
      const list = await this.d.source.fetch()
      const fetchedAt = this.d.clock.now()
      await this.d.cache.write({ fetchedAt, list }).catch((e: unknown) => this.d.logger.warn('could not save the server list', { error: String(e) }))
      this.set({ ...this.current, servers: list.servers, source: 'network', fetchedAt, loading: false, failed: false })
    } catch (e) {
      this.d.logger.warn('server list fetch failed', { error: e instanceof Error ? e.message : String(e) })
      this.set({ ...this.current, loading: false, failed: true })
    }
    return this.current
  }
}
