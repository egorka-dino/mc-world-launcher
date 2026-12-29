import { z } from 'zod'
import { versionIdSchema } from './versions'

export const modIdSchema = z.string().regex(/^[A-Za-z0-9]{1,32}$/)
export const pluginSlugSchema = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const PLUGIN = 'mcw:'
/** A project of Modrinth, or `mcw:<slug>` of the MC World catalog. */
export const projectIdSchema = z.union([modIdSchema, z.string().startsWith(PLUGIN).refine((id) => pluginSlugSchema.safeParse(id.slice(PLUGIN.length)).success)])
export const pluginId = (slug: string): string => PLUGIN + slug
/** null — a project of Modrinth. */
export const pluginSlug = (id: string): string | null => (id.startsWith(PLUGIN) ? id.slice(PLUGIN.length) : null)
export const MOD_PAGE_SIZE = 20
export const catalogKindSchema = z.enum(['mod', 'shader', 'resourcepack'])
/** What the owner of a server puts on it: a Paper plugin or a Fabric mod that works on the server side. */
export const ADDON_KINDS = ['plugin', 'server-mod'] as const
export type AddonKind = (typeof ADDON_KINDS)[number]
/** Everything that can be looked for on Modrinth: for the game and for an own server. */
export const sourceKindSchema = z.enum([...catalogKindSchema.options, ...ADDON_KINDS])
export type SourceKind = z.infer<typeof sourceKindSchema>
export const modSearchSchema = z.object({
  kind: sourceKindSchema,
  version: versionIdSchema,
  query: z.string().trim().max(120),
  offset: z.int().min(0).max(10_000),
}).strict()
export const modListSchema = z.object({ version: versionIdSchema }).strict()
export const modDetailsSchema = modListSchema.extend({ kind: sourceKindSchema, id: modIdSchema }).strict()
export const MAX_CATALOG_BODY = 16_000
export const catalogTranslationSchema = z.discriminatedUnion('field', [
  z.object({
    field: z.literal('summary'),
    items: z.array(z.object({ id: modIdSchema, text: z.string().max(512) }).strict()).max(MOD_PAGE_SIZE),
  }).strict(),
  z.object({
    field: z.literal('body'),
    items: z.tuple([z.object({ id: modIdSchema, text: z.string().max(MAX_CATALOG_BODY) }).strict()]),
  }).strict(),
])
export const modChangeSchema = modListSchema.extend({
  kind: catalogKindSchema,
  id: projectIdSchema,
  /** `pin` — the player keeps the version that is installed. */
  action: z.enum(['install', 'enable', 'disable', 'remove', 'pin', 'unpin']),
}).strict()

export type CatalogKind = z.infer<typeof catalogKindSchema>
export type ModSearch = z.infer<typeof modSearchSchema>
export type ModDetailsRequest = z.infer<typeof modDetailsSchema>
export type CatalogTranslationRequest = z.infer<typeof catalogTranslationSchema>
export interface CatalogTranslation { id: string; text: string }
export type ModChange = z.infer<typeof modChangeSchema>

export const catalogModSchema = z.object({
  id: projectIdSchema,
  title: z.string(),
  description: z.string(),
  icon: z.string().nullable(),
  downloads: z.int().nonnegative(),
  /** A mod of a server that every friend needs too. */
  friends: z.boolean().optional(),
})
export type CatalogMod = z.infer<typeof catalogModSchema>
export interface CatalogDetails {
  body: string
  categories: string[]
  gallery: { url: string; title: string | null }[]
  downloads: number
  supportedVersions: string[]
  compatible: boolean | null
  url: string
}
/** Versions of Minecraft: `from` and `to` included, `before` not. */
export interface GameRange { from: string | null; to: string | null; before?: string }
/** A mod the game of a certain version starts without. The player's file stays where it is. */
export interface SkippedMod {
  /** SHA-512 of the file. */
  key: string
  name: string
  /** `version` — it is for another Minecraft; `needs` — it cannot work without another mod that is skipped; `off` — the player has turned it off. */
  reason: 'version' | 'needs' | 'off'
  /** For `version`: what it is for. Empty when its author says it in a way that has no short name. */
  games: GameRange[]
  /** For `needs`: the name of that mod. */
  needs?: string
}
export const skippedOnSchema = modListSchema.extend({ key: z.string().regex(/^[a-f0-9]{128}$/) }).strict()
/** How a mod of another version of Minecraft gets on with being moved to this one. */
export interface MovingMod {
  id: string
  title: string
  icon: string | null
  enabled: boolean
  /**
   * `ready` — there is a release for this version; `later` — there is none yet, or none of what it requires; `unknown` — its catalog has not
   * answered. After the move: `moved`, and `clash` — it does not work with the rest.
   */
  state: 'ready' | 'later' | 'unknown' | 'moved' | 'clash'
}
/** What a move brings, or has brought. `needs` — what has to come along; `shaders` — the packs whose files fit this version too. */
export interface ModMove { from: string; sources: string[]; items: MovingMod[]; needs: string[]; shaders: string[] }
/**
 * There are mods on another version that are not here. `ready` — the names of those worth telling about now; `first` — nothing has been moved
 * here yet.
 */
export interface ModMoveOffer { from: string; first: boolean; ready: string[] }
export const modMoveSchema = modListSchema.extend({ from: versionIdSchema.optional() }).strict()
export interface ModPage { items: CatalogMod[]; next: number | null }
/** `pinned` — undefined when there is nothing to pin: only a mod from Modrinth has a version to keep. */
export interface InstalledMod extends CatalogMod { version: string; enabled: boolean; pinned?: boolean }
/** `supported` is about Fabric (mods, shaders); resource packs do not depend on a loader and work on any version. */
export interface ModList { supported: boolean; items: InstalledMod[]; shaders: InstalledMod[]; resourcepacks: InstalledMod[] }
