import { z } from 'zod'
import { versionIdSchema } from './versions'

export const modIdSchema = z.string().regex(/^[A-Za-z0-9]{1,32}$/)
export const MOD_PAGE_SIZE = 20
export const catalogKindSchema = z.enum(['mod', 'shader', 'resourcepack'])
export const modSearchSchema = z.object({
  kind: catalogKindSchema,
  version: versionIdSchema,
  query: z.string().trim().max(120),
  offset: z.int().min(0).max(10_000),
}).strict()
export const modListSchema = z.object({ version: versionIdSchema }).strict()
export const modDetailsSchema = modListSchema.extend({ kind: catalogKindSchema, id: modIdSchema }).strict()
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
  id: modIdSchema,
  action: z.enum(['install', 'enable', 'disable', 'remove']),
}).strict()

export type CatalogKind = z.infer<typeof catalogKindSchema>
export type ModSearch = z.infer<typeof modSearchSchema>
export type ModDetailsRequest = z.infer<typeof modDetailsSchema>
export type CatalogTranslationRequest = z.infer<typeof catalogTranslationSchema>
export interface CatalogTranslation { id: string; text: string }
export type ModChange = z.infer<typeof modChangeSchema>

export const catalogModSchema = z.object({
  id: modIdSchema,
  title: z.string(),
  description: z.string(),
  icon: z.string().nullable(),
  downloads: z.int().nonnegative(),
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
