import type { HostedPeer, PathInfo } from './friends'

/** Messages between main and the hidden network window (src/adapters/p2p/worker.ts). */

/** Commands from main to the network window. */
export type NetCommand =
  | { t: 'host-start'; coordinatorUrl: string; code: string; hostToken: string; serverPort: number; /** Its folder: ops.json is there. */ serverDir: string; hostNickname: string | null; /** Friends may take the pack with mobs from this server. */ mobPack?: boolean; onlyCandidates?: string | undefined }
  | { t: 'host-nickname'; nickname: string | null }
  /** What `ServerAddons.forFriends` has found, as text; null — there is nothing to tell. */
  | { t: 'host-mods'; code: string; mods: string | null }
  | { t: 'host-stop' }
  | { t: 'guest-connect'; id: number; coordinatorUrl: string; code: string; ticket: string; onlyCandidates?: string | undefined }
  | { t: 'guest-mods'; id: number; code: string }
  | { t: 'guest-close'; code: string }

/** Events from the network window to main. */
export type NetEvent =
  | { t: 'ready' }
  | { t: 'host-state'; online: boolean; peers: HostedPeer[] }
  | { t: 'guest-connected'; id: number; code: string; port: number; path: PathInfo | null }
  | { t: 'guest-failed'; id: number; code: string; kind: 'coordinator' | 'ice' | 'timeout' | 'host-left'; reason: string; vpn?: string | null }
  /** null — the host's launcher is older than the lists of mods, or could not make one. */
  | { t: 'guest-mods'; id: number; mods: string | null }
  | { t: 'guest-lost'; code: string; reason: string }
  | { t: 'log'; level: 'info' | 'warn'; msg: string; data?: object | undefined }

