import { z } from 'zod'
import type { PublicError } from './errors'
import { modIdSchema } from './mods'
import { cleanText } from './servers'

/** The mods of a server that a friend's game needs too. The host's launcher makes the list; it goes over the direct connection before the game starts. */

export const MAX_FRIEND_MODS = 256
/** Everything the friend's launcher agrees to read. */
export const MAX_FRIEND_MODS_BYTES = 256 * 1024

export const friendModSchema = z.object({
  /** The id from `fabric.mod.json`, in small letters. */
  id: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
  name: cleanText(80),
  version: z.string().max(40),
  sha512: z.string().regex(/^[a-f0-9]{128}$/),
  /** Where the host has found this very file on Modrinth. The friend's launcher does not rely on it and asks Modrinth itself. */
  project: modIdSchema.nullish(),
  versionId: modIdSchema.nullish(),
})
export type FriendMod = z.infer<typeof friendModSchema>

const listSchema = z.object({ v: z.literal(1), mods: z.array(friendModSchema).max(MAX_FRIEND_MODS) })

/** Of an own server: `path` — where the file is on this computer. */
export type OwnServerMod = FriendMod & { path?: string }

export const writeFriendMods = (mods: readonly FriendMod[]): string => JSON.stringify({ v: 1, mods })

/** null — nothing this launcher understands: it then joins as if there was no list. */
export function readFriendMods(text: string): FriendMod[] | null {
  try {
    const { mods } = listSchema.parse(JSON.parse(text))
    return [...new Map(mods.map((mod) => [mod.id, mod])).values()]
  } catch {
    return null
  }
}

/** What a game that joins a server is started with besides the player's own mods. */
export interface JoinMods {
  /** The server: what the player has added for it is kept under this name. */
  key: string
  mods: FriendMod[]
  /** An own server works with these. They matter only where the player has another version of the same mod. */
  own?: OwnServerMod[]
  /** The player's mods were updated before `mods` were compared with them, so they stay as they are now. */
  updated?: true
}

/** How far the mods for a friend's server are. */
export type FriendModsState =
  | { state: 'checking' }
  /** Bytes. */
  | { state: 'installing'; done: number; total: number }
  /** Modrinth does not know these files: the player decides. */
  | { state: 'unknown'; mods: { id: string; name: string }[] }
  | { state: 'failed'; error: PublicError }
  /** `replaced` — the player's own mods that step aside on this server only. */
  | { state: 'ready'; replaced: string[] }

/** After the server has refused a game without its mods. */
export interface MissingMod {
  /** The namespace of the unknown entries: the id of the mod. */
  id: string
  /** null — still looking for it, or no certain match on Modrinth. */
  title: string | null
}
export interface MissingModsState {
  mods: MissingMod[]
  status: 'searching' | 'ready' | 'installing' | 'installed'
  /** 0..1 */
  progress?: number | undefined
  error?: PublicError | undefined
}
