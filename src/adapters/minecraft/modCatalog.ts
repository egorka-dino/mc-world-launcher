import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, delimiter, join, relative } from 'node:path'
import { z } from 'zod'
import { LauncherError } from '@shared/errors'
import { catalogModSchema, modIdSchema } from '@shared/mods'
import { versionIdSchema } from '@shared/versions'
import type { ModChange, ModList, ModPage, ModSearch } from '@shared/mods'
import { SKIN_PINS } from '@shared/skins'
import { fabricVersionJson } from '@core/skins'
import { realish } from '../paths'
import { updatePackList } from './resourcePacks'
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
const packEntrySchema = catalogModSchema.extend({
  version: z.string(),
  versionId: modIdSchema,
  hash: modHashSchema,
  file: z.string().regex(/^[\w][\w .()+-]{0,150}\.zip$/i),
  versions: z.array(versionIdSchema),
})
type PackEntry = z.infer<typeof packEntrySchema>
type PackKind = Exclude<ModChange['kind'], 'mod'>
/** Where each pack kind lives in the game folder and in the launcher's own manifests. */
const PACKS: Record<PackKind, { folder: string; manifest: string }> = {
  shader: { folder: 'shaderpacks', manifest: 'shaders.json' },
  resourcepack: { folder: 'resourcepacks', manifest: 'resourcepacks.json' },
}
/** Iris (https://modrinth.com/mod/iris) reads shader packs; it and its Sodium dependency are installed as ordinary catalog mods. */
export const IRIS_ID = 'YL57xq9U'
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

/**
 * Points Iris at a shader pack through config/iris.properties (it reads `shaderPack` and `enableShaders` on start).
 * With `select` undefined it clears the selection when the removed pack is the selected one.
 * A failure here is not worth failing the install: Iris then starts with whatever the player chose in the game.
 */
async function setIrisShader(gameDir: string, removed: string, select: string | undefined): Promise<void> {
  const file = join(gameDir, 'config', 'iris.properties')
  try {
    const lines = (await readFile(file, 'utf8').catch((error: unknown) => {
      if (!missing(error)) throw error
      return ''
    })).split(/\r?\n/).filter((line, index, all) => line || index < all.length - 1)
    const key = (line: string) => /^\s*([^#!=:\s][^=:\s]*)\s*[=:]/.exec(line)?.[1]
    const selected = lines.find((line) => key(line) === 'shaderPack')?.replace(/^[^=:]*[=:]\s*/, '').replace(/\\(.)/g, '$1')
    if (!select && selected !== removed) return
    const set = (all: string[], name: string, value: string): string[] =>
      all.some((line) => key(line) === name) ? all.map((line) => key(line) === name ? `${name}=${value}` : line) : [...all, `${name}=${value}`]
    const next = select
      ? set(set(lines, 'shaderPack', select.replace(/[\\:=#! ]/g, (char) => `\\${char}`)), 'enableShaders', 'true')
      : lines.filter((line) => key(line) !== 'shaderPack')
    await mkdir(join(gameDir, 'config'), { recursive: true })
    await writeAtomic(file, next.join('\n') + '\n')
  } catch {
    // See above.
  }
}

/**
 * Turns a resource pack on or off in options.txt. It only adds or removes this one pack, so the other packs the player
 * enabled stay as they are, and the MC World Workshop pack (managed by the launcher's own prepare step, off by default) is untouched.
 * Best effort, like setIrisShader: without it the player enables the pack in the game.
 */
async function setOptionsPack(gameDir: string, file: string, enabled: boolean): Promise<void> {
  try {
    const path = join(gameDir, 'options.txt')
    const before = await readFile(path, 'utf8').catch((error: unknown) => {
      if (!missing(error)) throw error
      return ''
    })
    const name = new Set([`file/${file}`])
    const listed = updatePackList(before, 'resourcePacks', name, enabled ? `file/${file}` : undefined)
    const after = updatePackList(listed, 'incompatibleResourcePacks', name)
    if (after !== before) await writeAtomic(path, after)
  } catch {
    // See above.
  }
}

/** The installed manifest is committed only after all required JARs have been verified and staged. */
export class ModCatalog {
  private readonly changing = new Set<string>()

  constructor(private readonly root: string, private readonly source: Modrinth) {}

  private base(gameDir: string): string {
    // Aliases of the same game folder should use the same set. Hashing also keeps the Windows paths short.
    const path = realish(gameDir)
    const folder = process.platform === 'win32' ? path.toLowerCase() : path
    return join(this.root, createHash('sha256').update(folder).digest('hex'))
  }

  private dir(gameDir: string, version: string): string {
    return join(this.base(gameDir), version)
  }

  private async readPacks(gameDir: string, kind: PackKind): Promise<Map<string, PackEntry>> {
    const raw = await readFile(join(this.base(gameDir), PACKS[kind].manifest), 'utf8').catch((error: unknown) => {
      if (!missing(error)) throw error
      return '[]'
    })
    return new Map(z.array(packEntrySchema).max(MAX_MODS).parse(JSON.parse(raw)).map((item) => [item.id, item]))
  }

  private async read(dir: string): Promise<Map<string, Entry>> {
    const raw = await readFile(join(dir, 'installed.json'), 'utf8').catch((error: unknown) => {
      if (!missing(error)) throw error
      return '[]'
    })
    return new Map(z.array(installedSchema).max(MAX_MODS).parse(JSON.parse(raw)).map((item) => [item.id, item]))
  }

  search(request: ModSearch): Promise<ModPage> {
    if (request.kind !== 'resourcepack' && !Object.hasOwn(SKIN_PINS.profiles, request.version)) return Promise.resolve({ items: [], next: null })
    return this.source.search(request)
  }

  async list(gameDir: string, version: string): Promise<ModList> {
    const mods = await this.read(this.dir(gameDir, version))
    const own = async (kind: PackKind) => [...(await this.readPacks(gameDir, kind)).values()]
      .filter((item) => item.versions.includes(version))
      .map(({ id, title, description, icon, downloads, version }) => ({ id, title, description, icon, downloads, version, enabled: true }))
    return {
      supported: Object.hasOwn(SKIN_PINS.profiles, version),
      shaders: await own('shader'),
      resourcepacks: await own('resourcepack'),
      items: [...mods.values()].map(({ id, title, description, icon, downloads, version, enabled }) =>
        ({ id, title, description, icon, downloads, version, enabled })),
    }
  }

  async change(gameDir: string, { kind, version, id, action }: ModChange): Promise<ModList> {
    const dir = this.dir(gameDir, version)
    // One change at a time per game folder: shader packs and mods share the manifest directory and Iris.
    const lock = this.base(gameDir)
    if (this.changing.has(lock)) throw new LauncherError('ALREADY_RUNNING')
    if ((action === 'install' || action === 'enable') && kind !== 'resourcepack' && !Object.hasOwn(SKIN_PINS.profiles, version)) throw unavailable()
    this.changing.add(lock)
    try {
      if (kind !== 'mod') {
        await this.changePack(kind, gameDir, dir, version, id, action)
        return await this.list(gameDir, version)
      }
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
      this.changing.delete(lock)
    }
  }

  /** Shader packs (read by Iris) and resource packs (read by the game itself) are plain ZIPs in a folder of the game directory. */
  private async changePack(kind: PackKind, gameDir: string, dir: string, gameVersion: string, id: string, action: ModChange['action']): Promise<void> {
    if (action !== 'install' && action !== 'remove') throw unavailable()
    const shaders = kind === 'shader'
    const packs = await this.readPacks(gameDir, kind)
    const current = packs.get(id)
    const folder = join(gameDir, PACKS[kind].folder)
    const manifest = join(this.base(gameDir), PACKS[kind].manifest)
    const select = (file: string, on: boolean) => shaders ? setIrisShader(gameDir, file, on ? file : undefined) : setOptionsPack(gameDir, file, on)
    if (action === 'remove') {
      if (!current) return
      const versions = current.versions.filter((item) => item !== gameVersion)
      if (versions.length) packs.set(id, { ...current, versions })
      else packs.delete(id)
      await writeAtomic(manifest, JSON.stringify([...packs.values()]))
      if (!versions.length) {
        await rm(join(folder, current.file), { force: true })
        await select(current.file, false)
      }
      return
    }
    // Look the pack up first: an unsupported version should fail before anything is downloaded.
    const version = await this.source.latest(id, gameVersion, kind)
    const file = version && jarFile(version, '.zip')
    if (!version || !file || version.project_id !== id || packs.size >= MAX_MODS) throw unavailable()
    const name = basename(file.filename)
    if (!packEntrySchema.shape.file.safeParse(name).success) throw unavailable()
    // A shader pack does nothing without Iris (and Sodium, its required dependency). Resource packs need no mods.
    if (shaders) await this.install(dir, gameVersion, IRIS_ID, await this.read(dir))
    if (current?.versionId === version.id) {
      packs.set(id, { ...current, versions: [...new Set([...current.versions, gameVersion])] })
    } else {
      const taken = [...packs.values()].some((item) => item.id !== id && item.file === name)
      const exists = await lstat(join(folder, name)).then(() => true, () => false)
      // Never overwrite a pack that the player put there themselves.
      const target = taken || (exists && current?.file !== name) ? `${version.id}-${name}` : name
      if (!packEntrySchema.shape.file.safeParse(target).success) throw unavailable()
      await mkdir(folder, { recursive: true })
      const temp = join(folder, `${target}.${randomUUID()}.tmp`)
      try {
        await this.source.download(file, temp)
        await rename(temp, join(folder, target))
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined)
        throw error
      }
      if (current && current.file !== target) await rm(join(folder, current.file), { force: true })
      // A resource pack file is built for particular game versions: a different file is only known to fit this one.
      const versions = shaders ? [...(current?.versions ?? []), gameVersion] : [gameVersion]
      packs.set(id, {
        ...await this.source.project(id), version: version.version_number, versionId: version.id,
        hash: file.hashes.sha512, file: target, versions: [...new Set(versions)],
      })
      if (!shaders && current && current.file !== target) await select(current.file, false)
    }
    await mkdir(this.base(gameDir), { recursive: true })
    await writeAtomic(manifest, JSON.stringify([...packs.values()]))
    await select(packs.get(id)!.file, true)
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
    if (this.changing.has(this.base(gameDir))) throw new LauncherError('ALREADY_RUNNING')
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
