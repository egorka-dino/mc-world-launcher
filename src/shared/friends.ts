import { z } from 'zod'
import type { PublicError } from './errors'
import { NICKNAME_RE, SERVER_TYPES, normalizeInviteCode } from './p2pProtocol'
import type { PathInfo, ServerType } from './p2pProtocol'
import { SUPPORTED_VERSIONS } from './versions'

/**
 * Experimental "server for friends": the launcher runs a Minecraft server on this computer and friends' launchers reach it over a
 * direct WebRTC connection introduced by the free coordinator (coordinator/).
 */

/** The deployed coordinator (a separate free Cloudflare Worker, see coordinator/README.md). */
export const COORDINATOR_URL = 'https://mcwl-coordinator.mcworld.workers.dev'
export { STUN_SERVERS, describePath } from './p2pProtocol'
export type { PathInfo } from './p2pProtocol'

export const shareLink = (code: string, origin = COORDINATOR_URL): string => `${origin}/j/${code}`

export const GAME_MODES = ['survival', 'creative', 'adventure'] as const
export const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'] as const
export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 20

/** The versions a hosted server can run: the ones verified for the game itself. */
export const HOSTED_VERSIONS = SUPPORTED_VERSIONS

/** What an existing server has been given since it was made. `mobs` — Paper and pinned plugins open the same world; players join as before. */
export const HOSTED_FEATURES = ['mobs'] as const
export type HostedFeature = (typeof HOSTED_FEATURES)[number]
/** The version Paper and the plugins are pinned for. */
export const PAPER_VERSION = '26.3'
/** Paper does not run mods, and the plugins know one version of the game. */
export const mobsPossible = (c: { version: string; type: string }): boolean => c.type === 'vanilla' && c.version === PAPER_VERSION
export const MAX_HOSTED_SERVERS = 10
export const serverNameSchema = z.string().trim().min(1).max(40).regex(/^\P{Cc}*$/u)

export const hostedConfigSchema = z
  .object({
    version: z.string().refine((v) => HOSTED_VERSIONS.includes(v), 'unsupported version'),
    type: z.enum(SERVER_TYPES),
    gameMode: z.enum(GAME_MODES),
    difficulty: z.enum(DIFFICULTIES),
    pvp: z.boolean(),
    maxPlayers: z.int().min(MIN_PLAYERS).max(MAX_PLAYERS),
  })
  .strict()
export type HostedConfig = z.infer<typeof hostedConfigSchema>

export const createServerSchema = z.object({ name: serverNameSchema, config: hostedConfigSchema, acceptEula: z.literal(true) }).strict()
export const inviteCodeSchema = z.string().max(300).transform((v, ctx) => {
  const code = normalizeInviteCode(v)
  if (!code) ctx.addIssue({ code: 'custom', message: 'invalid invite code' })
  return code ?? ''
})

export const DEFAULT_HOSTED_CONFIG: HostedConfig = {
  version: '26.3', type: 'vanilla', gameMode: 'survival', difficulty: 'normal', pvp: true, maxPlayers: 8,
}


export type HostedStatus = 'stopped' | 'preparing' | 'starting' | 'running' | 'stopping' | 'error'

export interface HostedPeer {
  peer: string
  nickname: string
  /** The nickname was confirmed by an MC World sign-in. */
  verified: boolean
  state: 'connecting' | 'connected' | 'failed'
  path?: PathInfo | undefined
  /** Short technical reason when `failed` (for the log and the tooltip). */
  reason?: string | undefined
}

export interface HostedServerState {
  id: string
  name: string
  config: HostedConfig
  features: HostedFeature[]
  status: HostedStatus
  /** Download progress while preparing (0..1), when known. */
  progress?: number | undefined
  /** The invite code once the room exists on the coordinator. */
  code: string | null
  /** The coordinator connection of the running server: friends see the server online only while this is true. */
  online: boolean
  peers: HostedPeer[]
  /** Everybody on the server now, the owner too. */
  players: string[]
  error?: PublicError | undefined
  /** The signed-in MC World account manages it from the site; null — nobody is signed in. */
  site: boolean | null
}

export type FriendConnection =
  | { state: 'idle' }
  | { state: 'connecting' }
  | { state: 'connected'; port: number; path?: PathInfo | undefined }
  | { state: 'failed'; error: PublicError; reason?: string | undefined }

export interface FriendServer {
  code: string
  name: string
  version: string
  type: ServerType
  hostNickname: string
  /** null = not checked yet / coordinator unreachable. */
  online: boolean | null
  connection: FriendConnection
}

export interface FriendsState {
  servers: HostedServerState[]
  friends: FriendServer[]
  /** The MC World site can manage the servers: `off` — no account is selected or its sign-in has ended. */
  link: 'off' | 'connecting' | 'on'
}


export const isNickname = (s: string): boolean => NICKNAME_RE.test(s)
