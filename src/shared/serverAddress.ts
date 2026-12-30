/** Addresses of Minecraft servers. Shared by the launcher and the coordinator Worker, so no imports here. */

export const DEFAULT_MINECRAFT_PORT = 25565

/**
 * A host name or an IPv4 address, nothing else: the value ends up in the game's command line and in servers.dat, so a
 * leading `-`, spaces, slashes or a `host:port` mix are refused here rather than escaped later. Underscores are allowed:
 * real MC-World servers use them (`Geyser_craft.exaroton.me`) and the game resolves them.
 */
export const HOST = /^(?=.{1,253}$)[A-Za-z0-9_][A-Za-z0-9_-]{0,62}(?:\.[A-Za-z0-9_][A-Za-z0-9_-]{0,62})*$/

/** Where the game should connect right after it starts (quick play). */
export interface JoinTarget {
  host: string
  port: number
}

/** `host` or `host:port` (the default port is left out), exactly what the game's Multiplayer list and quick play use. */
export function serverAddress(server: { address: string; port: number | null }): string {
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
