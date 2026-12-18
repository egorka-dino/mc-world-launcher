import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { delimiter, join, relative } from 'node:path'
import { z } from 'zod'
import { LauncherError } from '@shared/errors'
import { catalogModSchema, modIdSchema } from '@shared/mods'
import type { ModChange, ModList, ModPage, ModSearch } from '@shared/mods'
import { SKIN_PINS } from '@shared/skins'
import { fabricVersionJson } from '@core/skins'
import { realish } from '../paths'
import { compatibleMod, dependencySchema, jarFile, modHashSchema } from './modrinth'
import type { ModDependency, ModVersion, Modrinth } from './modrinth'

const installedSchema = catalogModSchema.extend({
  version: z.string(),
  versionId: modIdSchema,
  hash: modHashSchema,
  enabled: z.boolean(),
  dependencies: z.array(dependencySchema),
})
type Entry = z.infer<typeof installedSchema>
const MAX_MODS = 256
const MAX_INSTALL = 32

const missing = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
const unavailable = () => new LauncherError('MOD_UNAVAILABLE')
const conflict = (name: string) => new LauncherError('MOD_DEPENDENCY', { params: { name } })

function requires(dependency: ModDependency, entry: Entry): boolean {
  return dependency.version_id ? dependency.version_id === entry.versionId : dependency.project_id === entry.id
}

function jarPath(dir: string, entry: Entry): string {
  return join(dir, `${entry.versionId}.jar`)
}

async function writeAtomic(file: string, contents: string): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, contents, { flag: 'wx' })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

/** The installed manifest is committed only after all required JARs have been verified and staged. */
export class ModCatalog {
  private readonly changing = new Set<string>()

  constructor(private readonly root: string, private readonly source: Modrinth) {}

  private dir(gameDir: string, version: string): string {
    // Aliases of the same game folder should use the same set. Hashing also keeps the Windows paths short.
    const path = realish(gameDir)
    const folder = process.platform === 'win32' ? path.toLowerCase() : path
    return join(this.root, createHash('sha256').update(folder).digest('hex'), version)
  }

  private async read(dir: string): Promise<Map<string, Entry>> {
    const raw = await readFile(join(dir, 'installed.json'), 'utf8').catch((error: unknown) => {
      if (!missing(error)) throw error
      return '[]'
    })
    return new Map(z.array(installedSchema).max(MAX_MODS).parse(JSON.parse(raw)).map((item) => [item.id, item]))
  }

  search(request: ModSearch): Promise<ModPage> {
    if (!Object.hasOwn(SKIN_PINS.profiles, request.version)) return Promise.resolve({ items: [], next: null })
    return this.source.search(request)
  }

  async list(gameDir: string, version: string): Promise<ModList> {
    const mods = await this.read(this.dir(gameDir, version))
    return {
      supported: Object.hasOwn(SKIN_PINS.profiles, version),
      items: [...mods.values()].map(({ id, title, description, icon, downloads, version, enabled }) =>
        ({ id, title, description, icon, downloads, version, enabled })),
    }
  }

  async change(gameDir: string, { version, id, action }: ModChange): Promise<ModList> {
    const dir = this.dir(gameDir, version)
    if (this.changing.has(dir)) throw new LauncherError('ALREADY_RUNNING')
    if ((action === 'install' || action === 'enable') && !Object.hasOwn(SKIN_PINS.profiles, version)) throw unavailable()
    this.changing.add(dir)
    try {
      const mods = await this.read(dir)
      const current = mods.get(id)
      if (action === 'install' || action === 'enable') {
        if (action === 'enable' && !current) throw unavailable()
        await this.install(dir, version, id, mods)
      } else if (current) {
        const dependent = [...mods.values()].find((item) =>
          item.id !== id && item.enabled && item.dependencies.some((dep) => dep.dependency_type === 'required' && requires(dep, current)))
        if (dependent) throw conflict(dependent.title)
        if (action === 'remove') mods.delete(id)
        else mods.set(id, { ...current, enabled: false })
        await writeAtomic(join(dir, 'installed.json'), JSON.stringify([...mods.values()]))
        if (action === 'remove') await rm(jarPath(dir, current), { force: true })
      }
      return await this.list(gameDir, version)
    } finally {
      this.changing.delete(dir)
    }
  }

  private async install(dir: string, gameVersion: string, id: string, mods: Map<string, Entry>): Promise<void> {
    const visited = new Set<string>()
    const downloads = new Map<Entry, NonNullable<ReturnType<typeof jarFile>>>()
    const visit = async (projectId?: string | null, versionId?: string | null): Promise<void> => {
      const key = projectId ?? versionId
      if (!key || (!visited.has(key) && visited.size >= MAX_INSTALL)) throw unavailable()
      let existing = projectId ? mods.get(projectId) : [...mods.values()].find((item) => item.versionId === versionId)
      let version: ModVersion | undefined
      if (!existing) {
        version = versionId ? await this.source.version(versionId) : await this.source.latest(key, gameVersion)
        if (!version || (projectId && version.project_id !== projectId) || (versionId && version.id !== versionId) ||
            !compatibleMod(version, gameVersion)) throw unavailable()
        existing = mods.get(version.project_id)
      }
      if (existing && versionId && existing.versionId !== versionId) throw conflict(existing.title)
      const entryId = existing?.id ?? version?.project_id
      if (!entryId) throw unavailable()
      if (visited.has(entryId)) return
      visited.add(entryId)
      let dependencies: ModDependency[]
      if (existing) {
        mods.set(entryId, { ...existing, enabled: true })
        dependencies = existing.dependencies
      } else {
        if (!version) throw unavailable()
        const file = jarFile(version)
        if (!file || mods.size >= MAX_MODS) throw unavailable()
        dependencies = version.dependencies
        const entry: Entry = {
          ...await this.source.project(entryId), versionId: version.id, version: version.version_number,
          hash: file.hashes.sha512, dependencies, enabled: true,
        }
        mods.set(entryId, entry)
        downloads.set(entry, file)
      }
      for (const dep of dependencies) {
        if (dep.dependency_type === 'required') await visit(dep.project_id, dep.version_id)
      }
    }

    await visit(id)
    const enabled = [...mods.values()].filter((item) => item.enabled)
    for (const item of enabled) {
      const incompatible = enabled.find((other) => item.id !== other.id &&
        item.dependencies.some((dep) => dep.dependency_type === 'incompatible' && requires(dep, other)))
      if (incompatible) throw conflict(incompatible.title)
    }

    await mkdir(dir, { recursive: true })
    const staged: string[] = []
    try {
      for (const [entry, file] of downloads) {
        const jar = jarPath(dir, entry)
        const temp = `${jar}.${randomUUID()}.tmp`
        staged.push(temp)
        await this.source.download(file, temp)
        await rename(temp, jar)
        staged.push(jar)
      }
      await writeAtomic(join(dir, 'installed.json'), JSON.stringify([...mods.values()]))
    } catch (error) {
      await Promise.allSettled(staged.map((file) => rm(file, { force: true })))
      throw error
    }
  }

  async prepare(gameDir: string, version: string): Promise<{ fabricId: string; modsFile: string } | undefined> {
    const dir = this.dir(gameDir, version)
    if (this.changing.has(dir)) throw new LauncherError('ALREADY_RUNNING')
    const enabled = [...(await this.read(dir)).values()].filter((item) => item.enabled)
    if (!enabled.length) return undefined
    const fabric = fabricVersionJson(version, SKIN_PINS)
    if (!fabric) throw unavailable()
    const paths = []
    for (const item of enabled) {
      const file = jarPath(dir, item)
      if (/[\r\n]/.test(file)) throw unavailable()
      if (!(await lstat(file).then((stat) => stat.isFile(), (error: unknown) => {
        if (!missing(error)) throw error
        return false
      }))) throw unavailable()
      const hash = createHash('sha512')
      for await (const chunk of createReadStream(file)) hash.update(chunk)
      if (hash.digest('hex') !== item.hash) throw unavailable()
      paths.push(file)
    }
    const list = join(dir, 'enabled.txt')
    // Fabric reads an @file line by line. Only the list's path goes through the platform path-list parser.
    const modsFile = list.includes(delimiter) ? relative(gameDir, list) : list
    if (!modsFile || modsFile.includes(delimiter)) throw unavailable()
    await writeAtomic(list, paths.join('\n') + '\n')
    return { fabricId: fabric.id, modsFile }
  }
}
