import { z } from 'zod'
import type { PublicError } from './errors'
import { softwareOf } from './friends'
import type { HostedFeature, HostedType } from './friends'
import { projectIdSchema } from './mods'
import type { AddonKind, GameRange } from './mods'

/** The plugins (Paper) or mods (Fabric) of an own server. Only the owner changes them, in the launcher; the site cannot. */
export interface ServerAddon {
  /** The name of the file, one of a kind on this server: the key for a change. */
  file: string
  /** The project on Modrinth or in the MC World catalog. */
  id: string | null
  title: string
  description: string
  icon: string | null
  version: string
  enabled: boolean
  /**
   * Where it came from: `launcher` — the support of mobs, nobody changes it; `modrinth` and `mcworld` — the catalogs; `file` — a JAR added in the launcher;
   * `own` — the owner put it into the folder, so the launcher never removes it.
   */
  source: 'launcher' | 'modrinth' | 'mcworld' | 'file' | 'own'
  /** Friends need this mod in their game too. */
  friends: boolean
  /** What it cannot start without and what is not on the server. */
  missing: string[]
  /** The owner keeps this version. Undefined when there is nothing to keep: only what is from Modrinth has versions to choose. */
  pinned?: boolean | undefined
}

export const addonChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('install'), project: projectIdSchema }).strict(),
  z.object({ action: z.enum(['enable', 'disable', 'remove', 'pin', 'unpin']), file: z.string().min(1).max(255) }).strict(),
])
export type AddonChange = z.infer<typeof addonChangeSchema>

/** A JAR the owner has chosen is for another Minecraft than the server. */
export interface AddonMismatch {
  title: string
  kind: AddonKind
  /** Of the server. */
  version: string
  /** What the file is for; empty when there is no short way to say it. */
  games: GameRange[]
  /** SHA-512 of the file: the answer is about this very file. */
  hash: string
  /** The project of the file on Modrinth and its build for this server, when both are certain. */
  better: { project: string; version: string } | null
}
/** What has come out of a file: the new list, or a question to the owner. */
export type AddonFileResult = { list: ServerAddon[] } | { ask: AddonMismatch }

/** What «Обновить всё» would do now. */
export interface AddonUpdates {
  /** The names of what has a newer release on Modrinth. */
  titles: string[]
  /** When the copy of the world that the owner can go back to was made. */
  copy: string | null
}
/** `waiting` — the server works, so everything happens at its next start; `kept` — the names of what does not work together in a newer version. */
export interface AddonUpdateResult { list: ServerAddon[]; kept: string[]; waiting: boolean }

export interface AddonsSummary {
  /** The owner has asked for the newer versions, and the next start brings them. */
  updateWaits?: boolean | undefined
  /** Why that start has not brought them: the earlier versions work. */
  updateError?: PublicError | undefined
  count: number
  /** The working server does not know about the latest changes yet. */
  restart: boolean
  /** Something is being installed now. */
  busy: boolean
  /** The one that did not let the server start, when its log says so. */
  culprit?: { file: string; title: string } | undefined
}

/** What this server can be given; a Vanilla one — nothing. */
export const addonKind = (server: { config: { type: HostedType }; features?: readonly HostedFeature[] | undefined }): AddonKind | null =>
  ({ paper: 'plugin', fabric: 'server-mod', vanilla: null } as const)[softwareOf(server)]
