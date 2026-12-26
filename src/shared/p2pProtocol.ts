/**
 * Wire protocol between the launcher and the free coordinator (coordinator/, a Cloudflare Worker with one Durable Object per
 * room). The coordinator only introduces peers: it issues one-time tickets and relays WebRTC offers, answers and ICE candidates.
 * Game traffic never passes through it. Shared by the Worker and the launcher, so no Node or DOM imports here.
 */

export const PROTOCOL_VERSION = 1

/** Invite codes: 8 characters without look-alikes (0/O, 1/I/L). Shown to players as `XXXX-XXXX`. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export const CODE_LENGTH = 8
export const NICKNAME_RE = /^[A-Za-z0-9_]{3,16}$/

/** Accepts `abcd-efgh`, ` ABCDEFGH `, or a share link that ends in the code; returns the canonical 8 characters or null. */
export function normalizeInviteCode(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > 300) return null
  let text = raw.trim()
  const fromUrl = /(?:[?&]code=|\/j\/)([A-Za-z0-9-]{8,9})(?:$|[&#/?])/.exec(text)
  if (fromUrl?.[1]) text = fromUrl[1]
  const code = text.replace(/[-\s]/g, '').toUpperCase()
  if (code.length !== CODE_LENGTH) return null
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return null
  return code
}

export const formatInviteCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`

/** What a friend's game needs to join: `vanilla` — any Minecraft without mods, on a server of Paper too. The deployed coordinator accepts only these. */
export const SERVER_TYPES = ['vanilla', 'fabric'] as const
export type ServerType = (typeof SERVER_TYPES)[number]

/** What a friend sees about a room before joining. */
export interface RoomInfo {
  code: string
  name: string
  version: string
  type: ServerType
  hostNickname: string
  online: boolean
}

export interface CreateRoomRequest {
  name: string
  version: string
  type: ServerType
  hostNickname: string
}
export interface CreateRoomResponse {
  code: string
  /** Secret that lets this launcher act as the room's host. Stored by the host launcher only. */
  hostToken: string
}

export interface TicketRequest {
  nickname: string
  /** MC World access token: when present the coordinator asks the site for the account's nickname and ignores `nickname`. */
  mcworldToken?: string
}
export interface TicketResponse {
  ticket: string
  nickname: string
  /** The nickname was confirmed by an MC World sign-in. */
  verified: boolean
}

/** Error bodies: `{ error: <code> }`. */
export const COORDINATOR_ERRORS = ['not_found', 'host_offline', 'bad_request', 'unauthorized', 'name_taken', 'room_full', 'account_invalid', 'exists'] as const
export type CoordinatorError = (typeof COORDINATOR_ERRORS)[number]

/** Opaque WebRTC signalling payload: an SDP description or one ICE candidate. */
export type SignalData =
  | { sdp: { type: 'offer' | 'answer'; sdp: string } }
  | { candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } | null }

/** Messages the coordinator sends to the host socket. */
export type ToHost =
  | { t: 'join'; peer: string; nickname: string; verified: boolean }
  | { t: 'signal'; peer: string; data: SignalData }
  | { t: 'leave'; peer: string }
/** Messages the host sends. */
export type FromHost = { t: 'signal'; peer: string; data: SignalData } | { t: 'kick'; peer: string }
/** Messages the coordinator sends to a guest socket. */
export type ToGuest = { t: 'welcome'; peer: string } | { t: 'signal'; data: SignalData } | { t: 'host-left' }
/** Messages a guest sends. */
export type FromGuest = { t: 'signal'; data: SignalData }

/** Keep-alive text frame answered by the Durable Object without waking it (hibernation auto-response). */
export const PING = 'ping'
export const PONG = 'pong'
/** The host pings this often; the room counts as online while the last ping is younger than HOST_STALE_MS. */
export const HOST_PING_MS = 15_000
export const HOST_STALE_MS = 50_000
export const TICKET_TTL_MS = 60_000
export const MAX_SIGNAL_BYTES = 16_384
export const MAX_GUESTS = 20

/** Public STUN only: no TURN relay in this prototype. When a direct path cannot be found the connection fails with a reason. */
export const STUN_SERVERS = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] as const

/** The selected ICE candidate pair: how the two launchers actually reached each other. Addresses are never reported. */
export interface PathInfo {
  /** host = same network, srflx/prflx = through NAT with hole punching, relay = TURN (never used here). */
  local: string
  remote: string
  protocol: string
  ipv6: boolean
  rttMs: number | null
  /** Name of the local network adapter the pair uses (en0, utun4, Wi-Fi…), when known. */
  iface?: string
}

export const describePath = (p: PathInfo): string =>
  `${p.local}→${p.remote} ${p.protocol}/${p.ipv6 ? 'IPv6' : 'IPv4'}${p.rttMs !== null ? ` ${p.rttMs} ms` : ''}`
