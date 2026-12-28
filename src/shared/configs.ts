import { z } from 'zod'
import { versionIdSchema } from './versions'

/** Settings files of mods and plugins. They stay on this computer: the site neither sees nor changes them. */
export const CONFIG_FORMATS = ['yaml', 'json', 'json5', 'toml', 'properties', 'hocon'] as const
export type ConfigFormat = (typeof CONFIG_FORMATS)[number]
export const MAX_CONFIG_BYTES = 1024 * 1024
export const MAX_CONFIG_FILES = 1000

const EXTENSIONS: Record<string, ConfigFormat> = {
  yml: 'yaml', yaml: 'yaml', json: 'json', jsonc: 'json', json5: 'json5', toml: 'toml', properties: 'properties', conf: 'hocon', hocon: 'hocon',
}
export const formatByName = (name: string): ConfigFormat | null => EXTENSIONS[/\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''] ?? null

const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
/** One name inside a folder: it leads nowhere else on any system. */
export const isPlainName = (name: string): boolean =>
  // eslint-disable-next-line no-control-regex
  name.length > 0 && name.length <= 255 && !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && !/^\.|[. ]$/.test(name) && !DEVICE.test(name)
/** `plugins/<…>` of a Paper server or `config/<…>` of Fabric and of the game, always with `/`. */
export const configPathSchema = z.string().max(1024).refine((path) => {
  const parts = path.split('/')
  return parts.length > 1 && parts.length <= 12 && (parts[0] === 'plugins' || parts[0] === 'config') && parts.every(isPlainName) && formatByName(path) !== null
}, 'not a settings file')

const fieldValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))])
/** One line of the simple form (the contract of MC World plugins, `ConfigFile.fields`). */
export const configFieldSchema = z.object({
  key: z.string().min(1).max(200),
  type: z.enum(['string', 'number', 'integer', 'boolean', 'enum', 'secret', 'list']),
  label: z.string().min(1).max(200),
  help: z.string().max(1000).optional(),
  default: fieldValue.nullish(),
  min: z.number().optional(),
  max: z.number().optional(),
  options: z.array(z.union([z.string(), z.number()])).max(100).optional(),
})
export type ConfigField = z.infer<typeof configFieldSchema>
export const configFileSchema = z.object({
  path: configPathSchema,
  format: z.enum(CONFIG_FORMATS),
  title: z.string().min(1).max(200),
  fields: z.array(configFieldSchema).max(200).optional(),
})
export type ConfigFile = z.infer<typeof configFileSchema>

/** Whose settings: an own server, or the game with the mods of this Minecraft version. The folder itself is only known to the main process. */
export const configTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('server'), id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/) }).strict(),
  z.object({ kind: z.literal('game'), version: versionIdSchema }).strict(),
])
export type ConfigTarget = z.infer<typeof configTargetSchema>
const revision = z.string().regex(/^[a-f0-9]{64}$/)
export const configListSchema = z.object({ target: configTargetSchema }).strict()
export const configReadSchema = configListSchema.extend({ path: configPathSchema }).strict()
export const configRestoreSchema = configReadSchema.extend({ revision }).strict()
/** `force` — the player has seen that the file is broken and wants it so. */
export const configSaveSchema = configRestoreSchema.extend({ text: z.string().max(MAX_CONFIG_BYTES), force: z.boolean() }).strict()

export interface ConfigEntry {
  path: string
  /** What the author calls it. */
  title: string | null
  /** The mod or plugin it certainly belongs to: `ServerAddon.file` on a server, the project id in the game. null — nobody knows. */
  owner: string | null
  /** The author promises this file, and it is not there yet. */
  exists: boolean
}
export interface ConfigDocument {
  path: string
  title: string | null
  format: ConfigFormat
  /** With `\n`; the file keeps its own line ends. */
  text: string
  /** What the file was when it was read: a save goes through only while it is still so. */
  revision: string
  /** There is an earlier version to go back to. */
  previous: boolean
  fields: ConfigField[]
}
