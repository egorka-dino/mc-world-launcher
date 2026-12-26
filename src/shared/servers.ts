import { z } from 'zod'

/**
 * MC-World servers shown in the launcher (item #61). The list comes from the site:
 * `GET https://mc-world.egorka.fun/api/launcher/servers` →
 * `{ servers: [{ id, name, address, port|null, version|null, status, players: { online, max }|null }] }`.
 * Minecraft uses an offline session: these servers run with `online-mode=false`.
 */
export const SERVERS_URL = 'https://mc-world.egorka.fun/api/launcher/servers'

export const DEFAULT_MINECRAFT_PORT = 25565
export const SERVER_STATUS_INTERVAL_MS = 30_000

/**
 * A host name or an IPv4 address, nothing else: the value ends up in the game's command line and in servers.dat, so a
 * leading `-`, spaces, slashes or a `host:port` mix are refused here rather than escaped later. Underscores are allowed:
 * real MC-World servers use them (`Geyser_craft.exaroton.me`) and the game resolves them.
 */
export const HOST = /^(?=.{1,253}$)[A-Za-z0-9_][A-Za-z0-9_-]{0,62}(?:\.[A-Za-z0-9_][A-Za-z0-9_-]{0,62})*$/

export const SERVER_STATUSES = ['online', 'offline', 'starting', 'stopping', 'unknown'] as const
export type ServerStatus = (typeof SERVER_STATUSES)[number]

export type ServerJoinState =
  | { kind: 'waking'; id: string; startedAt: number }
  | { kind: 'timeout' | 'fallback'; id: string }

/** Control characters never reach the UI or servers.dat; long names are cut. */
export const cleanText = (max: number) =>
  z
    .string()
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max))
    .pipe(z.string().min(1))

const serverPlayersSchema = z.object({ online: z.int().min(0), max: z.int().min(0) }).nullable()

export const serverStatusSchema = z.object({
  id: z.string(),
  status: z.enum(SERVER_STATUSES),
  players: serverPlayersSchema,
})
export type ServerStatusSnapshot = z.output<typeof serverStatusSchema>

export const serverPlayerNamesSchema = z.object({
  id: z.string(),
  players: z.array(cleanText(64)).max(1024),
})

export const launcherServerSchema = z.object({
  id: z.string().min(1).max(128),
  name: cleanText(64),
  address: z
    .string()
    .trim()
    .transform((s) => s.toLowerCase())
    .pipe(z.string().regex(HOST)),
  port: z.int().min(1).max(65535).nullable().optional().transform((p) => p ?? null),
  version: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null)),
  // A status this launcher does not know yet (the site may add one) reads as `unknown` instead of dropping the server.
  status: z.string().optional().transform((s): ServerStatus => (SERVER_STATUSES as readonly string[]).includes(s ?? '') ? (s as ServerStatus) : 'unknown'),
  players: serverPlayersSchema
    .optional()
    .transform((p) => p ?? null),
})

export type LauncherServer = z.output<typeof launcherServerSchema>

/** Every server the launcher can show: what the API returned minus entries it cannot use. */
export interface ServerList {
  servers: LauncherServer[]
}

/** What the renderer sees. `source: null` = nothing loaded yet (first start without internet). */
export interface ServerListState {
  servers: LauncherServer[]
  source: 'network' | 'cache' | null
  /** Epoch ms of the network fetch the list comes from. */
  fetchedAt: number | null
  /** A request is in flight. */
  loading: boolean
  /** The last request failed (the list, if any, is the saved one). */
  failed: boolean
  join?: ServerJoinState | undefined
}

export const EMPTY_SERVER_LIST_STATE: ServerListState = { servers: [], source: null, fetchedAt: null, loading: false, failed: false }

/**
 * Validate the API document. Entries that do not match are skipped (one bad server must not hide the others); a
 * document without a `servers` array is rejected. Duplicate ids keep the first entry.
 */
export function parseServerList(json: unknown): ServerList {
  const doc = json as { servers?: unknown } | null
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.servers)) throw new Error('server list has no servers array')
  const seen = new Set<string>()
  const servers: LauncherServer[] = []
  for (const raw of doc.servers.slice(0, 100)) {
    const r = launcherServerSchema.safeParse(raw)
    if (!r.success || seen.has(r.data.id)) continue
    seen.add(r.data.id)
    servers.push(r.data)
  }
  return { servers }
}

/** `host` or `host:port` (the default port is left out), exactly what the game's Multiplayer list and quick play use. */
export function serverAddress(server: Pick<LauncherServer, 'address' | 'port'>): string {
  return server.port === null || server.port === DEFAULT_MINECRAFT_PORT ? server.address : `${server.address}:${server.port}`
}

/**
 * The same server however it is written in servers.dat: case-insensitive, the default port is the same as no port.
 * Returns `null` for anything that is not `host[:port]`.
 */
export function normalizeAddress(ip: string): string | null {
  const m = /^([^:\s]+)(?::(\d{1,5}))?$/.exec(ip.trim().toLowerCase())
  if (!m) return null
  const port = m[2] === undefined ? DEFAULT_MINECRAFT_PORT : Number(m[2])
  return port === DEFAULT_MINECRAFT_PORT ? m[1]! : `${m[1]}:${port}`
}

/**
 * An address typed by the player or found in the game's list, in the form of `normalizeAddress`, or null when it cannot be used.
 * The host passes the same rule as the site's servers. A Cyrillic (IDN) name becomes the ASCII name the game asks DNS for.
 */
export function parseServerAddress(text: string): string | null {
  const m = /^([^:\s]+)(?::(\d{1,5}))?$/.exec(text.trim())
  if (!m) return null
  let host = m[1]!.toLowerCase()
  // eslint-disable-next-line no-control-regex -- anything outside ASCII
  if (/[^\u0000-\u007f]/.test(host)) {
    if (!/^[\p{L}\p{M}\p{N}._-]+$/u.test(host)) return null
    try {
      host = new URL(`http://${host}`).hostname
    } catch {
      return null
    }
  }
  const port = m[2] === undefined ? DEFAULT_MINECRAFT_PORT : Number(m[2])
  if (!HOST.test(host) || port < 1 || port > 65535) return null
  return serverAddress({ address: host, port })
}

/** The parts of an address from `parseServerAddress`. */
export function splitAddress(address: string): JoinTarget {
  const [host, port] = address.split(':')
  return { host: host!, port: port === undefined ? DEFAULT_MINECRAFT_PORT : Number(port) }
}

/** This computer: an own server or the local end of the connection to a friend. */
export const isLoopback = (address: string): boolean => /^(?:localhost|.*\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0)(?::\d+)?$/.test(address)

/**
 * The Minecraft version inside the site's version text: `26.3 (0.20.1)` and `26.3 (273)` (plugin/build numbers) are 26.3.
 * `null` when there is none, and then no version warning is shown.
 */
export function minecraftVersionOf(version: string | null): string | null {
  const m = version === null ? null : /(?:^|[^\d.])(\d+\.\d+(?:\.\d+)?)(?![\d.])/.exec(version)
  return m ? m[1]! : null
}

/** Where the game should connect right after it starts (quick play). */
export interface JoinTarget {
  host: string
  port: number
}
