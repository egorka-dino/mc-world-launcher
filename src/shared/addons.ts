import { z } from 'zod'
import { softwareOf } from './friends'
import type { HostedFeature, HostedType } from './friends'
import { projectIdSchema } from './mods'
import type { AddonKind } from './mods'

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
}

export const addonChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('install'), project: projectIdSchema }).strict(),
  z.object({ action: z.enum(['enable', 'disable', 'remove']), file: z.string().min(1).max(255) }).strict(),
])
export type AddonChange = z.infer<typeof addonChangeSchema>

export interface AddonsSummary {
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
