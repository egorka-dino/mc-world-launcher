import { z } from 'zod'
import type { AddonsSummary } from './addons'
import type { PublicError } from './errors'
import type { FriendModsState } from './friendMods'
import { NICKNAME_RE, normalizeInviteCode } from './p2pProtocol'
import type { PathInfo, ServerType } from './p2pProtocol'
import { SUPPORTED_VERSIONS } from './versions'

/**
 * Experimental "server for friends": the launcher runs a Minecraft server on this computer and friends' launchers reach it over a
 * direct WebRTC connection introduced by the free coordinator (coordinator/).
 */

/** The deployed coordinator (a separate free Cloudflare Worker, see coordinator/README.md). The launcher talks to it here. */
export const COORDINATOR_URL = 'https://mcwl-coordinator.mcworld.workers.dev'
/** The same Worker under its custom domain: the origin of the links people copy. Links with the address above keep working. */
export const SHARE_ORIGIN = 'https://join.mcworld.egorka.fun'
export { STUN_SERVERS, describePath } from './p2pProtocol'
export type { PathInfo } from './p2pProtocol'

export const shareLink = (code: string, origin = SHARE_ORIGIN): string => `${origin}/j/${code}`

export const GAME_MODES = ['survival', 'creative', 'adventure'] as const
export const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'] as const
export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 20

/** The versions a hosted server can run: the ones verified for the game itself. */
export const HOSTED_VERSIONS = SUPPORTED_VERSIONS

/**
 * What a server was made as. New servers are Paper or Fabric; `vanilla` is offered only for a version without a stable build of Paper, and
 * the servers made by 0.19 and 0.20 keep it. The coordinator knows only what a friend needs to join (`ServerType` in p2pProtocol.ts).
 */
export const HOSTED_TYPES = ['paper', 'vanilla', 'fabric'] as const
export type HostedType = (typeof HOSTED_TYPES)[number]
/** The versions with a stable build of Paper, pinned in src/adapters/hosting/paperServer.ts. PaperMC has none for 26.4 yet. */
export const PAPER_VERSIONS: readonly string[] = ['26.3', '1.21.1']
/** The types to choose from for a new server; the first one is the default. */
export const hostedTypes = (version: string): readonly HostedType[] => [PAPER_VERSIONS.includes(version) ? 'paper' : 'vanilla', 'fabric']

/** What an existing server has been given since it was made. `mobs` — pinned plugins, and Paper opens the world of a Vanilla server; players join as before. */
export const HOSTED_FEATURES = ['mobs'] as const
export type HostedFeature = (typeof HOSTED_FEATURES)[number]
/** The version the plugins for mobs are pinned for. */
export const MOBS_VERSION = '26.3'
/** Paper does not run mods, and the plugins know one version of the game. */
export const mobsPossible = (c: { version: string; type: HostedType }): boolean => c.type !== 'fabric' && c.version === MOBS_VERSION
/** What really runs: a Vanilla server that was given mobs is opened by Paper since then. */
export const softwareOf = (s: { config: { type: HostedType }; features?: readonly HostedFeature[] | undefined }): HostedType =>
  s.config.type === 'vanilla' && s.features?.includes('mobs') ? 'paper' : s.config.type
export const MAX_HOSTED_SERVERS = 10
export const serverNameSchema = z.string().trim().min(1).max(40).regex(/^\P{Cc}*$/u)

export const hostedConfigSchema = z
  .object({
    version: z.string().refine((v) => HOSTED_VERSIONS.includes(v), 'unsupported version'),
    type: z.enum(HOSTED_TYPES),
    gameMode: z.enum(GAME_MODES),
    difficulty: z.enum(DIFFICULTIES),
    pvp: z.boolean(),
    maxPlayers: z.int().min(MIN_PLAYERS).max(MAX_PLAYERS),
  })
  .strict()
  .refine((c) => c.type !== 'paper' || PAPER_VERSIONS.includes(c.version), { path: ['type'], message: 'no stable Paper for this version' })
export type HostedConfig = z.infer<typeof hostedConfigSchema>

export const createServerSchema = z.object({ name: serverNameSchema, config: hostedConfigSchema, acceptEula: z.literal(true) }).strict()
export const inviteCodeSchema = z.string().max(300).transform((v, ctx) => {
  const code = normalizeInviteCode(v)
  if (!code) ctx.addIssue({ code: 'custom', message: 'invalid invite code' })
  return code ?? ''
})

export const DEFAULT_HOSTED_CONFIG: HostedConfig = {
  version: '26.3', type: 'paper', gameMode: 'survival', difficulty: 'normal', pvp: true, maxPlayers: 8,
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
  /** The nicknames with the rights of an operator, while the server runs. */
  operators: string[]
  error?: PublicError | undefined
  /** Its plugins or mods; null — this server cannot have any. */
  addons: AddonsSummary | null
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
  /** The mods for this server, from the press of Play until the game ends. */
  mods?: FriendModsState | undefined
}

export interface FriendsState {
  servers: HostedServerState[]
  friends: FriendServer[]
  /** The MC World site can manage the servers: `off` — no account is selected or its sign-in has ended. */
  link: 'off' | 'connecting' | 'on'
  /** The nickname of the player of this launcher: the host of the servers above. */
  nickname: string | null
}


export const isNickname = (s: string): boolean => NICKNAME_RE.test(s)
