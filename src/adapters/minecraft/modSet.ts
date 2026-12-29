import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { LauncherError } from '@shared/errors'
import { configFileSchema } from '@shared/configs'
import { catalogModSchema, modIdSchema, pluginId } from '@shared/mods'
import type { SourceKind } from '@shared/mods'
import type { Plugin, PluginFile, PluginKind, PluginVersion } from '@shared/plugins'
import type { Transfer } from '@core/ports'
import { compatibleMod, dependencySchema, jarFile, listsOtherLoaders, modHashSchema } from './modrinth'
import type { ModDependency, ModVersion, Modrinth } from './modrinth'

/** A set of files from Modrinth that work together: the mods of the game (`ModCatalog`) or the plugins and mods of an own server (`ServerAddons`). */
export const installedSchema = catalogModSchema.extend({
  version: z.string(),
  versionId: modIdSchema,
  hash: modHashSchema,
  enabled: z.boolean(),
  dependencies: z.array(dependencySchema),
  /** The settings files the author has described (MC World catalog). */
  config: z.array(configFileSchema).optional(),
  /** The player keeps this version. */
  pinned: z.boolean().optional(),
})
export type ModEntry = z.infer<typeof installedSchema>
export type ModDownload = NonNullable<ReturnType<typeof jarFile>>

export const MAX_MODS = 256
const MAX_INSTALL = 32

export const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
export const unavailable = (): LauncherError => new LauncherError('MOD_UNAVAILABLE')
export const conflict = (name: string): LauncherError => new LauncherError('MOD_DEPENDENCY', { params: { name } })

/** Whether it is about this project. Which of its versions fit, only the JARs know: authors often name the version that was the newest then. */
export function requires(dependency: ModDependency, entry: ModEntry): boolean {
  return dependency.project_id ? dependency.project_id === entry.id : dependency.version_id === entry.versionId
}
/** An author names the version that does not get on with the mod, or all of them. */
const excludes = (dependency: ModDependency, entry: ModEntry): boolean =>
  dependency.version_id ? dependency.version_id === entry.versionId : dependency.project_id === entry.id

/** `needer` names a version of `needed` on Modrinth, and another one is here: their JARs have to tell whether that is enough. */
export interface Loose { needer: ModEntry; needed: ModEntry }

export async function writeAtomic(file: string, contents: string | Uint8Array): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, contents, { flag: 'wx' })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

/**
 * Adds the project `id` and everything it requires to `mods`, turning on what is already there. Returns what has to be downloaded; nothing
 * is written. Throws when a required project has no file for this game or two of them do not work together. `loose` gets what only the JARs can
 * tell; without it another version than the named one is a conflict.
 */
export async function addToSet(source: Modrinth, kind: SourceKind, gameVersion: string, id: string, mods: Map<string, ModEntry>, loose?: Loose[]): Promise<Map<ModEntry, ModDownload>> {
  const visited = new Set<string>()
  const downloads = new Map<ModEntry, ModDownload>()
  /** The project, or null when only other loaders need it. */
  const visit = async (projectId?: string | null, versionId?: string | null, maybeForOthers = false, needer?: ModEntry): Promise<string | null> => {
    const key = projectId ?? versionId
    if (!key || (!visited.has(key) && visited.size >= MAX_INSTALL)) throw unavailable()
    let existing = projectId ? mods.get(projectId) : [...mods.values()].find((item) => item.versionId === versionId)
    let version: ModVersion | undefined
    if (!existing) {
      version = versionId ? await source.version(versionId) : await source.latest(key, gameVersion, kind)
      if (!version || (projectId && version.project_id !== projectId) || (versionId && version.id !== versionId) || !compatibleMod(version, gameVersion, kind)) {
        if (maybeForOthers) return null
        throw unavailable()
      }
      existing = mods.get(version.project_id)
    }
    if (existing && versionId && existing.versionId !== versionId) {
      if (!loose || !needer) throw conflict(existing.title)
      loose.push({ needer, needed: existing })
    }
    const entryId = existing?.id ?? version?.project_id
    if (!entryId) throw unavailable()
    if (visited.has(entryId)) return entryId
    visited.add(entryId)
    let entry: ModEntry, others = false
    if (existing) {
      entry = { ...existing, enabled: true }
    } else {
      if (!version) throw unavailable()
      const file = jarFile(version)
      if (!file || mods.size >= MAX_MODS) throw unavailable()
      others = listsOtherLoaders(version, kind)
      entry = {
        ...await source.project(entryId, kind), versionId: version.id, version: version.version_number,
        hash: file.hashes.sha512, dependencies: version.dependencies, enabled: true,
      }
      downloads.set(entry, file)
    }
    mods.set(entryId, entry)
    const needed: ModDependency[] = []
    for (const dep of entry.dependencies) {
      const project = dep.dependency_type === 'required' ? await visit(dep.project_id, dep.version_id, others, entry) : dep.project_id
      if (dep.dependency_type !== 'required' || project !== null) needed.push({ ...dep, project_id: project })
    }
    entry.dependencies = needed
    return entryId
  }

  await visit(id)
  const enabled = [...mods.values()].filter((item) => item.enabled)
  for (const item of enabled) {
    const incompatible = enabled.find((other) => item.id !== other.id &&
      item.dependencies.some((dep) => dep.dependency_type === 'incompatible' && excludes(dep, other)))
    if (incompatible) throw conflict(incompatible.title)
  }
  return downloads
}

/** The MC World catalog. */
export interface PluginSource {
  /** The newest version for this place, asked now: the site may have taken the access or the plugin away. */
  find(slug: string, kind: PluginKind, gameVersion: string): Promise<{ plugin: Plugin; version: PluginVersion }>
  /** Checks the size and the SHA-256; returns the SHA-512. */
  download(file: PluginFile, destination: string, transfer?: Transfer): Promise<string>
}
export interface Sources { modrinth: Modrinth; plugins?: PluginSource | undefined }
/** `fetch` writes the checked file and returns its SHA-512. */
export interface Download { entry: ModEntry; name: string; size: number; fetch(destination: string, transfer?: Transfer): Promise<string> }
/** Published versions never change, so the hash of the file says it all. */
export const pluginVersionId = ({ file }: PluginVersion): string => `mcw${file.sha256.slice(0, 29)}`

export async function addProject({ modrinth }: Sources, kind: SourceKind, gameVersion: string, id: string, mods: Map<string, ModEntry>, loose?: Loose[]): Promise<Download[]> {
  return [...await addToSet(modrinth, kind, gameVersion, id, mods, loose)].map(([entry, file]) => fromModrinth(modrinth, entry, file))
}
export const fromModrinth = (modrinth: Modrinth, entry: ModEntry, file: ModDownload): Download => ({
  entry, name: file.filename, size: file.size,
  fetch: async (destination, { signal, onBytes } = {}) => { await modrinth.download(file, destination, signal, onBytes); return entry.hash },
})

/** `needs` — the projects of Modrinth it requires. The `hash` of its entry is known only after `fetch`. */
export const fromPlugins = (plugins: PluginSource, kind: PluginKind, { plugin, version }: { plugin: Plugin; version: PluginVersion }, needs: readonly string[], enabled: boolean): Download => ({
  entry: {
    id: pluginId(plugin.slug), title: plugin.name, description: plugin.summary, icon: null, downloads: 0, version: version.version, versionId: pluginVersionId(version), hash: '',
    enabled, config: version.config, ...(kind !== 'plugin' && plugin.side === 'both' ? { friends: true } : {}),
    dependencies: needs.map((project) => ({ dependency_type: 'required', project_id: project })),
  },
  name: version.file.name, size: version.file.size, fetch: (destination, transfer) => plugins.download(version.file, destination, transfer),
})

/** Adds or updates a plugin of MC World with what it requires from Modrinth. The `hash` of its entry is known only after `fetch`. */
export async function addPlugin(sources: Sources, kind: PluginKind, gameVersion: string, slug: string, mods: Map<string, ModEntry>, loose?: Loose[]): Promise<Download[]> {
  const { modrinth, plugins } = sources, id = pluginId(slug)
  if (!plugins) throw unavailable()
  const { plugin, version } = await plugins.find(slug, kind, gameVersion)
  const current = mods.get(id)
  if (current?.versionId === pluginVersionId(version)) return addProject(sources, kind, gameVersion, id, mods, loose)
  if (!current && mods.size >= MAX_MODS) throw unavailable()
  const needs = await Promise.all(version.dependencies.map(({ project }) => modrinth.resolve(project)))
  // An update leaves what is turned off so.
  const download = fromPlugins(plugins, kind, { plugin, version }, needs, current?.enabled ?? true), { entry } = download, downloads = [download]
  mods.set(id, entry)
  if (entry.enabled) for (const project of needs) downloads.push(...await addProject(sources, kind, gameVersion, project, mods, loose))
  return downloads
}
