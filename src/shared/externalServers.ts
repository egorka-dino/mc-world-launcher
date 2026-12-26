import { z } from 'zod'
import { cleanText, parseServerAddress } from './servers'
import { versionIdSchema } from './versions'

/** Third-party servers: added in the launcher or already in the game's Multiplayer list. An address identifies a server. */

export const MAX_EXTERNAL_SERVERS = 100
export const SERVER_NAME_MAX = 64
/** While the tab is open; one question per server. */
export const EXTERNAL_STATUS_INTERVAL_MS = 60_000

/** Names from the game may carry colour codes. */
export const externalNameSchema = z.string().transform((s) => s.replace(/\u00a7./g, '')).pipe(cleanText(SERVER_NAME_MAX))
/** An address in the exact form main gives out. */
export const externalAddressSchema = z.string().max(260).refine((a) => parseServerAddress(a) === a, 'not a server address')
export const externalAddSchema = z.object({ address: z.string().min(1).max(300) }).strict()
export const externalTargetSchema = z.object({ address: externalAddressSchema }).strict()
export const externalUpdateSchema = z
  .object({ address: externalAddressSchema, name: externalNameSchema, version: versionIdSchema.nullable() })
  .strict()
export const externalRefreshSchema = z.object({ force: z.boolean() }).strict()

export interface ExternalServer {
  address: string
  name: string
  /** `checking`: not asked yet. */
  status: 'checking' | 'online' | 'offline'
  /** What Play starts; null: nothing is known, so the selected version. */
  version: string | null
  /** What the launcher would choose by itself. */
  autoVersion: string | null
  /** The player chose the version. */
  pinned: boolean
  players: { online: number; max: number } | null
  /** `data:image/png;base64,…`, checked by main. */
  icon: string | null
  /** The server says that it checks the Minecraft licence. Silence means nothing: many such servers do not say it. */
  checksLicense: boolean
  /** The last game did not get in. */
  refused: boolean
  /** Play was pressed: the server is being asked before the game starts. */
  joining: boolean
}

export interface ExternalServersState {
  /** Most recently played first, then in the order of the game's list. */
  servers: ExternalServer[]
  /** The game's list was not read yet. */
  loading: boolean
  /** The game's list cannot be read or written: only the servers added in the launcher are here. */
  failed: boolean
}

export const EMPTY_EXTERNAL_STATE: ExternalServersState = { servers: [], loading: true, failed: false }
