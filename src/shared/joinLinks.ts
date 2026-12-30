import { normalizeInviteCode } from './p2pProtocol'
import { isLoopback, parseServerAddress } from './serverAddress'

/**
 * Links that take the player straight into a game on one server. They say only which server it is: no name, version, mods or launch
 * options, and nothing that manages the server. People share the HTTPS address of a page of the coordinator, which hands the same target to
 * the launcher. Shared by the Worker and the launcher, so no Node, DOM or package imports here.
 */
export type JoinLink =
  /** An own server or a friend's one: the invite code. */
  | { kind: 'friend'; code: string }
  /** A server of MC World: its id in the public list. */
  | { kind: 'world'; id: string }
  /** Any other Java server: `host` or `host:port`. */
  | { kind: 'external'; address: string }

export const LAUNCHER_SCHEME = 'mcworld-launcher'
const WORLD_ID = /^[A-Za-z0-9_-]{1,128}$/

export const friendJoin = (raw: string): JoinLink | null => {
  const code = normalizeInviteCode(raw)
  return code === null ? null : { kind: 'friend', code }
}

export const worldJoin = (id: string): JoinLink | null => (WORLD_ID.test(id) ? { kind: 'world', id } : null)

/** Null for this computer too: there everybody has their own servers, not the one that was meant. */
export function externalJoin(raw: string): JoinLink | null {
  const address = raw.length <= 300 ? parseServerAddress(raw) : null
  if (address === null || isLoopback(address)) return null
  try {
    // 127.1 and 2130706433 are this computer as well.
    if (isLoopback(new URL(`http://${address}`).hostname)) return null
  } catch {
    return null
  }
  return { kind: 'external', address }
}

/** The same target written the same way. */
export const joinKey = (link: JoinLink): string => `${link.kind}:${link.kind === 'friend' ? link.code : link.kind === 'world' ? link.id : link.address}`

/**
 * What the player copies. A friend's link is the invitation with a mark: launchers and pages that do not know the mark treat it as the plain
 * invitation, which adds the server to the list.
 */
export function joinPageUrl(link: JoinLink, origin: string): string {
  if (link.kind === 'friend') return `${origin}/j/${link.code}?play=1`
  return link.kind === 'world' ? `${origin}/play/world/${link.id}` : `${origin}/play/server/${link.address}`
}

/** What the page opens. */
export function joinLauncherUrl(link: JoinLink): string {
  if (link.kind === 'friend') return `${LAUNCHER_SCHEME}://friends/join?code=${link.code}&play=1`
  return link.kind === 'world' ? `${LAUNCHER_SCHEME}://play/world?id=${link.id}` : `${LAUNCHER_SCHEME}://play/server?address=${encodeURIComponent(link.address)}`
}

/** The target of a page of the coordinator, or null when it is not a page of a join link. */
export function readJoinPage(url: URL): JoinLink | null {
  const [root, second = '', third = '', ...rest] = url.pathname.split('/').filter(Boolean)
  if (root === 'j' && !third) return url.searchParams.get('play') === '1' ? friendJoin(second) : null
  if (root !== 'play' || rest.length) return null
  try {
    return second === 'world' ? worldJoin(third) : second === 'server' ? externalJoin(decodeURIComponent(third)) : null
  } catch {
    return null
  }
}

/** The target of a `mcworld-launcher:` link; null — a join link that cannot be used; undefined — another link. */
export function readJoinUrl(url: URL): JoinLink | null | undefined {
  const { hostname, pathname, searchParams } = url
  const friend = hostname === 'friends' && pathname === '/join' && searchParams.has('play')
  if (!friend && !(hostname === 'play' && (pathname === '/world' || pathname === '/server'))) return undefined
  const name = friend ? 'code' : pathname === '/world' ? 'id' : 'address'
  const expected = friend ? ['code', 'play'] : [name]
  // Exactly what the launcher itself writes: anything more is not a link of ours.
  if (url.username || url.password || url.port || url.hash || [...searchParams.keys()].sort().join() !== expected.join()) return null
  if (friend && searchParams.get('play') !== '1') return null
  const value = searchParams.get(name)!
  return friend ? friendJoin(value) : pathname === '/world' ? worldJoin(value) : externalJoin(value)
}
