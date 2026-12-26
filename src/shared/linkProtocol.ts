/**
 * The site ↔ launcher link: the owner of a server started in this launcher manages it from the MC World site. The launcher keeps one
 * WebSocket to the coordinator while it is open and signed in; the site leaves short-lived typed actions there. The coordinator only
 * stores and forwards them (one Durable Object per account), the launcher checks and performs them. Shared by the Worker and the
 * launcher, so no Node, DOM or package imports here. The site keeps its own copy of these shapes (app/shared/own-servers.ts).
 */

/** Everything the site can ask for. The launcher validates the fields of each kind (src/shared/linkActions.ts). */
export const LINK_ACTION_KINDS = [
  'server.start', 'server.stop', 'server.restart',
  'command.run',
  'mobs.enable', 'mobs.status',
  'mob.list', 'mob.install', 'mob.remove', 'mob.check', 'mob.summon', 'mob.egg',
  'datapack.install', 'datapack.remove',
  'placement.report', 'placement.control',
  'pack.state', 'pack.set',
] as const
export type LinkActionKind = (typeof LINK_ACTION_KINDS)[number]

/** Why an action was not done. The site shows its own Russian text for each. */
export const LINK_ERRORS = [
  /** The computer with the server is off, the launcher is closed or signed out. */
  'LAUNCHER_OFFLINE',
  'SERVER_UNKNOWN',
  /** The launcher did not get or finish the action in time; it will not be performed later. */
  'EXPIRED',
  /** The launcher was closed in the middle of the action. */
  'INTERRUPTED',
  /** The launcher refused the action: a kind, command, name or file outside the closed list. */
  'REFUSED',
  'BUSY',
  'SERVER_STOPPED',
  'SERVER_RUNNING',
  'OTHER_SERVER_RUNNING',
  /** People play: the action restarts or stops the server and was not confirmed. */
  'PLAYERS_ONLINE',
  'PLAYER_OFFLINE',
  /** A server with mods or of another version can never have mobs of MC World. */
  'MOBS_UNSUPPORTED',
  /** The server can have them, but their support was not added yet. */
  'MOBS_OFF',
  'NO_SPACE',
  /** The owner stopped it in the launcher. */
  'CANCELLED',
  'COMMAND_FAILED',
  'DOWNLOAD_FAILED',
  'START_FAILED',
  'NOT_FOUND',
  'FAILED',
] as const
export type LinkError = (typeof LINK_ERRORS)[number]

export type LinkServerStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'error'
/** What the site shows about a server. Addresses, folders and invite codes are not here. */
export interface LinkServer {
  id: string
  name: string
  version: string
  /** `paper`, `vanilla` or `fabric`, as the server was made. A `vanilla` one with `mobs` runs Paper. */
  type: string
  /** What was added to the server: `mobs`. */
  features: string[]
  status: LinkServerStatus
  players: string[]
  maxPlayers: number
}
/** As the site receives it: `offline` — the launcher is not connected now. */
export type AccountServer = Omit<LinkServer, 'status'> & { status: LinkServerStatus | 'offline' }

export type LinkResult = { ok: true; value: Record<string, unknown> } | { ok: false; error: LinkError; message?: string }
/** `sent` — the launcher has it. */
export type LinkActionState = { id: string; state: 'waiting' | 'sent' } | { id: string; state: 'done'; result: LinkResult }

/** Launcher → coordinator. */
export type FromLauncher =
  | { t: 'servers'; servers: LinkServer[] }
  /** The action has begun: it may finish after its expiry, which only limits the start. */
  | { t: 'started'; id: string }
  | { t: 'result'; id: string; result: LinkResult }
/** Coordinator → launcher. */
export type ToLauncher =
  /** `now` corrects a wrong clock of the player's computer; `account` is the opaque owner of these servers. */
  | { t: 'welcome'; now: number; account: string }
  | { t: 'action'; id: string; serverId: string; expiresAt: number; action: { kind: LinkActionKind } & Record<string, unknown> }

export interface LinkTicketResponse { ticket: string }
export interface NewLinkAction { id: string; serverId: string; ttlMs: number; action: { kind: string } & Record<string, unknown> }

export const LINK_TICKET_TTL_MS = 60_000
/** The launcher proves its sign-in again this often: a revoked sign-in loses the link soon. */
export const LINK_RENEW_MS = 15 * 60_000
export const LINK_MAX_AGE_MS = 25 * 60_000
export const LINK_PING_MS = 30_000
export const LINK_STALE_MS = 75_000
export const LINK_MIN_TTL_MS = 5_000
export const LINK_MAX_TTL_MS = 5 * 60_000
/** A begun action is given up after this. */
export const LINK_RUN_MS = 10 * 60_000
/** A finished action answers a repeated question this long. */
export const LINK_KEEP_MS = 10 * 60_000
export const LINK_MAX_MESSAGE = 64 * 1024
export const LINK_MAX_SERVERS = 10
export const LINK_MAX_WAITING = 20
export const LINK_ACCOUNT_RE = /^[a-f0-9]{64}$/
export const LINK_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
