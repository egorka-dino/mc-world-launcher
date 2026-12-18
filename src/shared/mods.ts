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
export const modChangeSchema = modListSchema.extend({
  kind: catalogKindSchema,
  id: modIdSchema,
  action: z.enum(['install', 'enable', 'disable', 'remove']),
}).strict()

export type CatalogKind = z.infer<typeof catalogKindSchema>
export type ModSearch = z.infer<typeof modSearchSchema>
export type ModChange = z.infer<typeof modChangeSchema>

export const catalogModSchema = z.object({
  id: modIdSchema,
  title: z.string(),
  description: z.string(),
  icon: z.string().nullable(),
  downloads: z.int().nonnegative(),
})
export type CatalogMod = z.infer<typeof catalogModSchema>
export interface ModPage { items: CatalogMod[]; next: number | null }
export interface InstalledMod extends CatalogMod { version: string; enabled: boolean }
/** `supported` is about Fabric (mods, shaders); resource packs do not depend on a loader and work on any version. */
export interface ModList { supported: boolean; items: InstalledMod[]; shaders: InstalledMod[]; resourcepacks: InstalledMod[] }
