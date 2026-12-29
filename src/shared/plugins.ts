import { z } from 'zod'
import { configFileSchema } from './configs'
import { pluginSlugSchema } from './mods'
import type { SourceKind } from './mods'
import { versionIdSchema } from './versions'

/** The catalog of MC World (contract v1). The site shows it only to accounts with this feature; the launcher asks every time. */
export const PLUGINS_FEATURE = 'mcworld_plugins'
export const PLUGIN_OWNERS: readonly string[] = ['egorka-dino']
export const MAX_PLUGIN_FILE = 256 * 1024 * 1024
/** What it is looked for: a mod of the game, or a plugin or mod of an own server. */
export const pluginKindSchema = z.enum(['mod', 'plugin', 'server-mod'])
export type PluginKind = z.infer<typeof pluginKindSchema>
export const isPluginKind = (kind: SourceKind): kind is PluginKind => pluginKindSchema.safeParse(kind).success
export const pluginListSchema = z.object({ kind: pluginKindSchema, version: versionIdSchema }).strict()

const line = (max: number) => z.string().trim().min(1).max(max)
/** Broken items are left out, the others work. */
const lenient = <T extends z.ZodType>(item: T, max: number) =>
  z.array(z.unknown()).catch([]).transform((all) => all.flatMap((one): z.output<T>[] => {
    const parsed = item.safeParse(one)
    return parsed.success ? [parsed.data] : []
  }).slice(0, max))

/** Only a file of a release of an allowed owner. */
export function isReleaseFile(value: string): boolean {
  const found = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/[A-Za-z0-9._-]+\/releases\/download\/[^/?#\\]+\/[^/?#\\]+\.jar$/.exec(value)
  // An address that a parser would read differently (`..`, spaces) is not taken.
  return found !== null && PLUGIN_OWNERS.includes(found[1]!) && URL.canParse(value) && new URL(value).href === value
}

export const pluginFileSchema = z.object({
  name: z.string().max(150).regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*\.jar$/),
  url: z.string().max(1000).refine(isReleaseFile),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.int().positive().max(MAX_PLUGIN_FILE),
})
export type PluginFile = z.infer<typeof pluginFileSchema>

const dependencySchema = z.object({ source: z.string(), project: z.string().max(64), required: z.boolean().default(true) })
const versionSchema = z.object({
  version: line(64),
  minecraft: z.array(z.string()).min(1),
  publishedAt: z.iso.datetime({ offset: true }),
  changelog: z.string().max(20_000).catch(''),
  file: pluginFileSchema,
  // A version whose needs are not clear cannot be installed whole.
  dependencies: z.array(dependencySchema).max(50).default([])
    .transform((all) => all.filter(({ required }) => required))
    .refine((all) => all.every(({ source, project }) => source === 'modrinth' && /^[A-Za-z0-9!@$()`.+,"\-']+$/.test(project) && !/^\.+$/.test(project))),
  config: lenient(configFileSchema, 20),
})
export type PluginVersion = z.infer<typeof versionSchema>

export const pluginSchema = z.object({
  slug: pluginSlugSchema,
  name: line(100),
  summary: z.string().max(500).catch(''),
  description: z.string().max(50_000).catch(''),
  side: z.enum(['client', 'server', 'both']),
  loader: z.enum(['fabric', 'paper']),
  icon: z.string().nullable().catch(null),
  cover: z.string().nullable().catch(null),
  gallery: lenient(z.object({ url: z.string(), alt: z.string().max(300).catch('') }), 12),
  repository: z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/).nullable().catch(null),
  license: z.string().max(100).catch(''),
  requirements: lenient(line(500), 20),
  stage: z.string().max(40).catch(''),
  versions: lenient(versionSchema, 200),
})
export type Plugin = z.infer<typeof pluginSchema>
export const pluginsReplySchema = z.object({ schema: z.literal(1), plugins: lenient(pluginSchema, 500) })

/** The versions for this Minecraft, the newest first; none when it is not for this place. */
export function versionsFor(plugin: Plugin, { kind, version }: { kind: PluginKind; version: string }): PluginVersion[] {
  if (plugin.loader !== (kind === 'plugin' ? 'paper' : 'fabric') || plugin.side === (kind === 'mod' ? 'server' : 'client')) return []
  return plugin.versions.filter(({ minecraft }) => minecraft.includes(version)).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
}

/** What the window sees: no addresses of files. The addresses of pictures carry a key, so they are neither stored nor logged. */
export interface McWorldPlugin extends Pick<Plugin, 'name' | 'summary' | 'description' | 'side' | 'icon' | 'cover' | 'gallery' | 'repository' | 'license' | 'requirements' | 'stage'> {
  /** The id of the project among the installed ones. */
  id: string
  versions: Pick<PluginVersion, 'version' | 'publishedAt' | 'changelog'>[]
}
