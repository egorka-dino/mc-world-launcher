import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { LauncherError } from '@shared/errors'
import { catalogModSchema, modIdSchema } from '@shared/mods'
import type { SourceKind } from '@shared/mods'
import { compatibleMod, dependencySchema, jarFile, listsOtherLoaders, modHashSchema } from './modrinth'
import type { ModDependency, ModVersion, Modrinth } from './modrinth'

/** A set of files from Modrinth that work together: the mods of the game (`ModCatalog`) or the plugins and mods of an own server (`ServerAddons`). */
export const installedSchema = catalogModSchema.extend({
  version: z.string(),
  versionId: modIdSchema,
  hash: modHashSchema,
  enabled: z.boolean(),
  dependencies: z.array(dependencySchema),
})
export type ModEntry = z.infer<typeof installedSchema>
export type ModDownload = NonNullable<ReturnType<typeof jarFile>>

export const MAX_MODS = 256
const MAX_INSTALL = 32

export const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
export const unavailable = (): LauncherError => new LauncherError('MOD_UNAVAILABLE')
export const conflict = (name: string): LauncherError => new LauncherError('MOD_DEPENDENCY', { params: { name } })

export function requires(dependency: ModDependency, entry: ModEntry): boolean {
  return dependency.version_id ? dependency.version_id === entry.versionId : dependency.project_id === entry.id
}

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
 * is written. Throws when a required project has no file for this game or two of them do not work together.
 */
export async function addToSet(source: Modrinth, kind: SourceKind, gameVersion: string, id: string, mods: Map<string, ModEntry>): Promise<Map<ModEntry, ModDownload>> {
  const visited = new Set<string>()
  const downloads = new Map<ModEntry, ModDownload>()
  const visit = async (projectId?: string | null, versionId?: string | null, maybeForOthers = false): Promise<boolean> => {
    const key = projectId ?? versionId
    if (!key || (!visited.has(key) && visited.size >= MAX_INSTALL)) throw unavailable()
    let existing = projectId ? mods.get(projectId) : [...mods.values()].find((item) => item.versionId === versionId)
    let version: ModVersion | undefined
    if (!existing) {
      version = versionId ? await source.version(versionId) : await source.latest(key, gameVersion, kind)
      if (!version || (projectId && version.project_id !== projectId) || (versionId && version.id !== versionId) || !compatibleMod(version, gameVersion, kind)) {
        if (maybeForOthers) return false
        throw unavailable()
      }
      existing = mods.get(version.project_id)
    }
    if (existing && versionId && existing.versionId !== versionId) throw conflict(existing.title)
    const entryId = existing?.id ?? version?.project_id
    if (!entryId) throw unavailable()
    if (visited.has(entryId)) return true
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
    for (const dep of entry.dependencies) if (dep.dependency_type !== 'required' || await visit(dep.project_id, dep.version_id, others)) needed.push(dep)
    entry.dependencies = needed
    return true
  }

  await visit(id)
  const enabled = [...mods.values()].filter((item) => item.enabled)
  for (const item of enabled) {
    const incompatible = enabled.find((other) => item.id !== other.id &&
      item.dependencies.some((dep) => dep.dependency_type === 'incompatible' && requires(dep, other)))
    if (incompatible) throw conflict(incompatible.title)
  }
  return downloads
}
