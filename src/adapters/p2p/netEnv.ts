/**
 * What the computer's routing says about the connection, for diagnostics: whether traffic to the internet goes through a VPN
 * or another tunnel (then STUN sees the VPN server's address, and hole punching usually fails).
 * Only reads routes; it never changes them. Parsers are pure so they are tested with real command output.
 */

/** Interface names of tunnels (macOS utun/ipsec/ppp, OpenVPN tun/tap, WireGuard) and VPN adapters on Windows. */
const TUNNEL_NAME = /^(utun|ipsec|ppp|tun|tap|wg|gpd)\d*|vpn|wireguard|wintun|openvpn|tap-windows|nordlynx|proton|forti|cisco|anyconnect|zerotier|tailscale/i

export const isTunnelInterface = (name: string): boolean => TUNNEL_NAME.test(name)

/** `route -n get 1.1.1.1` (macOS): the interface traffic to the internet actually takes (with a VPN's 0/1 route, utunN). */
export function parseMacRouteGet(out: string): string | null {
  return /^\s*interface:\s*(\S+)/m.exec(out)?.[1] ?? null
}

interface WinRoute {
  dest: number
  mask: number
  gateway: string
  iface: string
  metric: number
}

const ipToInt = (ip: string): number | null => {
  const p = ip.split('.').map(Number)
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0 : null
}

/** IPv4 "Active Routes" of `route print -4` (Windows); the interface column is the local address of the adapter. */
export function parseWindowsRoutes(out: string): WinRoute[] {
  const routes: WinRoute[] = []
  for (const line of out.split('\n')) {
    const cols = line.trim().split(/\s+/)
    if (cols.length !== 5) continue
    const [d, m, gateway, iface, metric] = cols as [string, string, string, string, string]
    const dest = ipToInt(d)
    const mask = ipToInt(m)
    if (dest === null || mask === null || ipToInt(iface) === null || !/^\d+$/.test(metric)) continue
    routes.push({ dest, mask, gateway, iface, metric: Number(metric) })
  }
  return routes
}

const maskBits = (mask: number): number => mask.toString(2).replace(/0/g, '').length

/** The route Windows would pick for `target`: longest prefix, then lowest metric. */
export function windowsRouteTo(routes: WinRoute[], target: string): WinRoute | null {
  const t = ipToInt(target)
  if (t === null) return null
  const matching = routes.filter((r) => ((t & r.mask) >>> 0) === ((r.dest & r.mask) >>> 0))
  matching.sort((a, b) => maskBits(b.mask) - maskBits(a.mask) || a.metric - b.metric)
  return matching[0] ?? null
}

export interface NetworkInterfaceLike {
  address: string
  family: string | number
  internal: boolean
}

/** Interface name for a local address (from `os.networkInterfaces()`), e.g. to tell which adapter a candidate used. */
export function interfaceOf(address: string, interfaces: Record<string, NetworkInterfaceLike[] | undefined>): string | null {
  const bare = address.replace(/%.*$/, '').replace(/^\[|\]$/g, '')
  for (const [name, list] of Object.entries(interfaces)) if (list?.some((i) => i.address.replace(/%.*$/, '') === bare)) return name
  return null
}

export interface NetEnv {
  /** Interface name that carries internet traffic (null when unknown). */
  internetInterface: string | null
  /** Set when that interface is a VPN or tunnel. */
  vpn: string | null
}
