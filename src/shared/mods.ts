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
  action: z.enum(['install', 'enable', 'disable', 'remove']),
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
export interface ModPage { items: CatalogMod[]; next: number | null }
export interface InstalledMod extends CatalogMod { version: string; enabled: boolean }
/** `supported` is about Fabric (mods, shaders); resource packs do not depend on a loader and work on any version. */
export interface ModList { supported: boolean; items: InstalledMod[]; shaders: InstalledMod[]; resourcepacks: InstalledMod[] }
