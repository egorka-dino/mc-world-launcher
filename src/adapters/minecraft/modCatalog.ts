import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import { basename, delimiter, join, relative } from 'node:path'
import { z } from 'zod'
import { LauncherError } from '@shared/errors'
import { catalogModSchema, modIdSchema, pluginSlug } from '@shared/mods'
import { versionIdSchema } from '@shared/versions'
import type { ModChange, ModList, ModMove, ModMoveOffer, ModPage, ModSearch, MovingMod } from '@shared/mods'
import { SKIN_PINS } from '@shared/skins'
import { fabricVersionJson } from '@core/skins'
import { realish } from '../paths'
import { updatePackList } from './resourcePacks'
import { compatibleMod, jarFile, modHashSchema } from './modrinth'
import type { Modrinth } from './modrinth'
import { NOTHING_MOVED, findMoves, leftOf, moveSchema, nearest, readySchema } from './modMove'
import type { MoveState, Moves, Ready } from './modMove'
import { MAX_MODS, addPlugin, addProject, conflict, installedSchema, missing, requires, unavailable, writeAtomic } from './modSet'
import type { Loose, ModEntry as Entry, PluginSource } from './modSet'
import { readJar } from '../hosting/jarInfo'
import type { JarInfo } from '../hosting/jarInfo'
import { UPDATE_LIMITS, mustFit, otherVersions, transfer, within } from './pluginUpdate'
import type { UpdateLimits } from './pluginUpdate'
import { clash, filesOf, findUnits, mayUpdate, mustAgree, nameProjects, tryOn } from './modrinthUpdate'
import type { Unit } from './modrinthUpdate'
import type { ConfigOwner, UpdateWatch } from '@core/services/Addons'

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

const HOUR = 3_600_000
/** Modrinth is not asked at every start. */
export const CHECK_EVERY = 6 * HOUR
const CHECK_AGAIN = HOUR / 6
/** How long the versions before the latest update are kept. */
export const KEEP_PREVIOUS = 30 * 24 * HOUR
const updatesSchema = z.object({
  /** When to ask Modrinth again. */
  next: z.number().catch(0),
  /** The versions the player has gone back from. */
  rejected: z.array(modIdSchema).catch([]),
  /** The latest update; `fresh` — no game has started with it yet. Its earlier files are still here. */
  previous: z.object({
    at: z.number(), fresh: z.boolean(), items: z.array(z.object({ before: installedSchema.nullable(), after: installedSchema })),
  }).optional().catch(undefined),
})
type Updates = z.infer<typeof updatesSchema>
const MAX_REJECTED = 500

function jarPath(dir: string, entry: Entry): string {
  return join(dir, `${entry.versionId}.jar`)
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

/** Writes the list for `fabric.addMods`; returns how the game has to be told about it. */
export async function writeModsFile(gameDir: string, list: string, paths: readonly string[]): Promise<string> {
  // Fabric reads an @file line by line. Only the list's path goes through the platform path-list parser.
  const modsFile = list.includes(delimiter) ? relative(gameDir, list) : list
  if (!modsFile || modsFile.includes(delimiter) || paths.some((path) => /[\r\n]/.test(path))) throw unavailable()
  await writeAtomic(list, paths.join('\n') + '\n')
  return modsFile
}

const moving = ({ id, title, icon, enabled }: Entry, state: MovingMod['state']): MovingMod => ({ id, title, icon, enabled, state })

/** The installed manifest is committed only after all required JARs have been verified and staged. */
export class ModCatalog {
  private readonly changing = new Set<string>()
  private readonly updating = new Map<string, Promise<void>>()
  private readonly moving = new Map<string, { stop: AbortController; done: Promise<ModMove> }>()
  private readonly names = new Map<string, Pick<ConfigOwner, 'ids' | 'name'>>()

  /** `shelf` — where the earlier versions go, as `<SHA-512>.jar`: a server may still work with one of them (JoinModFiles). */
  constructor(private readonly root: string, private readonly source: Modrinth, private readonly plugins?: PluginSource, private readonly shelf?: string, private readonly limits = UPDATE_LIMITS, private readonly now: () => number = Date.now,
    /** The hashes of the files in `mods/` that the player has turned off. */
    private readonly turnedOff: (gameDir: string, version: string) => ReadonlySet<string> = () => new Set()) {}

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
      items: [...mods.values()].map((mod) => {
        const { id, title, description, icon, downloads, version, enabled, pinned } = mod
        return { id, title, description, icon, downloads, version, enabled, ...(pluginSlug(id) === null ? { pinned: pinned === true } : {}) }
      }),
    }
  }

  /** The mods of this version as the owners of files in `config/`. */
  async owners(gameDir: string, version: string): Promise<ConfigOwner[]> {
    const dir = this.dir(gameDir, version), owners: ConfigOwner[] = []
    for (const entry of (await this.read(dir)).values()) {
      let names = this.names.get(entry.hash)
      if (!names) {
        // A file that is gone or spoiled is a trouble of the start of the game, not of its settings.
        const info = await readFile(jarPath(dir, entry)).then((bytes) => readJar(bytes, 'server-mod'), () => null)
        names = { ids: info?.ids ?? [], name: info?.name ?? '' }
        if (info) this.names.set(entry.hash, names)
      }
      owners.push({ key: entry.id, enabled: entry.enabled, ...names, files: entry.config })
    }
    return owners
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
      if (action === 'pin' || action === 'unpin') {
        if (!current || pluginSlug(id) !== null) throw unavailable()
        mods.set(id, { ...current, pinned: action === 'pin' })
        await writeAtomic(join(dir, 'installed.json'), JSON.stringify([...mods.values()]))
        // What has been waiting comes with the next start.
        if (action === 'unpin') await this.writeUpdates(dir, { ...await this.readUpdates(dir), next: 0 })
      } else if (action === 'install' || action === 'enable') {
        if (action === 'enable' && !current) throw unavailable()
        await this.install(gameDir, dir, version, id, mods, action === 'install')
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
    if ((action !== 'install' && action !== 'remove') || pluginSlug(id) !== null) throw unavailable()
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
    if (shaders) await this.install(gameDir, dir, gameVersion, IRIS_ID, await this.read(dir))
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

  /**
   * Before a start of the game: the mods from the MC World catalog get the version that is first there now, and those from Modrinth the newest
   * release. They change together with what they require, or stay as they were. Never rejects because of one of them.
   */
  async update(gameDir: string, version: string, watch: UpdateWatch): Promise<void> {
    const lock = this.base(gameDir)
    // A game that starts now gets the mods that are on their way. Whoever has asked for them hears about a failure.
    await this.moving.get(lock)?.done.catch(() => undefined)
    const now = this.updating.get(lock)
    if (now) return now
    if (this.changing.has(lock) || !Object.hasOwn(SKIN_PINS.profiles, version)) return
    this.changing.add(lock)
    const work = this.updateAll(gameDir, version, watch).finally(() => { this.changing.delete(lock); this.updating.delete(lock) })
    this.updating.set(lock, work)
    return work
  }

  private async updateAll(gameDir: string, version: string, watch: UpdateWatch): Promise<void> {
    const dir = this.dir(gameDir, version), installed = await this.read(dir)
    const [others, units] = await Promise.all([otherVersions(this.plugins, 'mod', version, installed.values(), this.limits, watch), this.askModrinth(dir, version, installed, watch)])
    const parts = others.length + (units.length ? 1 : 0), part = (at: number) => ({ ...watch, progress: (fraction: number) => watch.progress((at + fraction) / parts) })
    if (units.length) {
      try {
        await this.replace(gameDir, dir, version, units, part(0))
      } catch (e) {
        watch.failed('modrinth', e)
        await this.askLater(dir, CHECK_AGAIN)
      }
    }
    for (const [at, { id, plugins }] of others.entries()) {
      try {
        await this.install(gameDir, dir, version, id, await this.read(dir), true, { plugins, watch: part(parts - others.length + at) })
      } catch (e) {
        watch.failed(id, e)
      }
    }
  }

  // --- Modrinth -----------------------------------------------------------------------------------------------------

  private async readUpdates(dir: string): Promise<Updates> {
    const raw = await readFile(join(dir, 'updates.json'), 'utf8').then((text): unknown => JSON.parse(text), () => ({}))
    return updatesSchema.safeParse(raw).data ?? { next: 0, rejected: [] }
  }
  private writeUpdates(dir: string, updates: Updates): Promise<void> {
    return writeAtomic(join(dir, 'updates.json'), JSON.stringify({ ...updates, rejected: updates.rejected.slice(-MAX_REJECTED) }))
  }
  private async askLater(dir: string, wait: number): Promise<void> {
    await this.writeUpdates(dir, { ...await this.readUpdates(dir), next: this.now() + wait }).catch(() => undefined)
  }

  private async askModrinth(dir: string, version: string, installed: ReadonlyMap<string, Entry>, watch: UpdateWatch): Promise<Unit[]> {
    if (![...installed.values()].some(mayUpdate)) return []
    try {
      const updates = await this.readUpdates(dir), wait = updates.next - this.now()
      // A clock that has been set back must not stop the updates.
      if (wait > 0 && wait <= CHECK_EVERY) return []
      if (updates.previous && this.now() - updates.previous.at > KEEP_PREVIOUS) delete updates.previous
      const units = await findUnits(this.source, 'mod', version, installed, this.limits, watch, new Set(updates.rejected))
      await this.writeUpdates(dir, { ...updates, next: this.now() + CHECK_EVERY })
      await this.sweep(dir)
      return units
    } catch (e) {
      watch.failed('modrinth', e)
      await this.askLater(dir, CHECK_AGAIN)
      return []
    }
  }

  /** Every file has its own name here, so the list is the only thing that changes, and it changes at once. */
  private async replace(gameDir: string, dir: string, version: string, units: readonly Unit[], watch: UpdateWatch): Promise<void> {
    const mods = await this.read(dir), changing = new Set(units.map(({ current }) => current.id)), stage = randomUUID()
    const load = transfer(filesOf(units), this.limits.quietMs, watch), temp = ({ entry }: { entry: Entry }) => `${jarPath(dir, entry)}.${stage}.tmp`
    const now = (entry: Entry) => readFile(jarPath(dir, entry)).then((bytes) => readJar(bytes, 'server-mod'), () => null)
    try {
      const rest = [...mods.values()].filter(({ id }) => !changing.has(id)), off = await Promise.all(rest.filter((item) => !item.enabled).map(now))
      const { taken, files } = await tryOn(units, 'server-mod', version, { path: temp, now, load, fixed: await this.jars(gameDir, dir, version, rest), off: off.filter((jar) => jar !== null) })
      if (!taken.length) return
      nameProjects(mods)
      const items = files.map(({ entry }) => ({ before: mods.get(entry.id) ?? null, after: entry }))
      for (const { after } of items) mods.set(after.id, after)
      watch.signal?.throwIfAborted()
      for (const file of files) await rename(temp(file), jarPath(dir, file.entry))
      await this.writeUpdates(dir, { ...await this.readUpdates(dir), previous: { at: this.now(), fresh: true, items } })
      await writeAtomic(join(dir, 'installed.json'), JSON.stringify([...mods.values()]))
    } finally {
      load.end()
      await this.sweep(dir)
    }
  }

  /** Only what is installed and what the player can go back to stays. */
  private async sweep(dir: string): Promise<void> {
    try {
      const { previous } = await this.readUpdates(dir), kept = new Set([...(await this.read(dir)).values(), ...(previous?.items ?? []).flatMap(({ before }) => before ?? [])].map(({ versionId }) => `${versionId}.jar`))
      for (const name of await readdir(dir)) if (/\.(?:jar|tmp)$/.test(name) && !kept.has(name)) await rm(join(dir, name), { force: true })
    } catch {
      // The next time.
    }
  }

  /** Whether the game has not started since the latest update and can go back to what was before it. */
  async restorable(gameDir: string, version: string): Promise<boolean> {
    const dir = this.dir(gameDir, version), { previous } = await this.readUpdates(dir)
    if (!previous?.fresh) return false
    const mods = await this.read(dir), items = previous.items.filter(({ before, after }) => before && mods.get(after.id)?.versionId === after.versionId)
    const there = await Promise.all(items.map(({ before }) => lstat(jarPath(dir, before!)).then((stat) => stat.isFile(), () => false)))
    return items.length > 0 && there.every(Boolean)
  }

  /** The game works with the latest update. */
  async approve(gameDir: string, version: string): Promise<void> {
    const dir = this.dir(gameDir, version), updates = await this.readUpdates(dir)
    if (updates.previous?.fresh) await this.writeUpdates(dir, { ...updates, previous: { ...updates.previous, fresh: false } })
  }

  /** Back to the versions before the latest update; those that have come with it are not taken again. */
  async restore(gameDir: string, version: string): Promise<void> {
    const dir = this.dir(gameDir, version), lock = this.base(gameDir)
    if (this.changing.has(lock)) throw new LauncherError('ALREADY_RUNNING')
    this.changing.add(lock)
    try {
      if (!(await this.restorable(gameDir, version))) throw unavailable()
      const { previous, ...updates } = await this.readUpdates(dir), mods = await this.read(dir), added: Entry[] = []
      for (const { before, after } of previous!.items) {
        const current = mods.get(after.id)
        // What the player has changed since then stays.
        if (current?.versionId !== after.versionId) continue
        if (before) mods.set(after.id, { ...before, enabled: current.enabled, ...(current.pinned === undefined ? {} : { pinned: current.pinned }) })
        else added.push(current)
      }
      for (let left = -1; left !== added.length;) {
        left = added.length
        for (const one of [...added]) if (![...mods.values()].some((mod) => mod.id !== one.id && mod.dependencies.some((dep) => dep.dependency_type === 'required' && requires(dep, one)))) {
          mods.delete(one.id)
          added.splice(added.indexOf(one), 1)
        }
      }
      const rejected = [...new Set([...updates.rejected, ...previous!.items.flatMap(({ before, after }) => (before ? after.versionId : []))])]
      await this.writeUpdates(dir, { ...updates, rejected, previous })
      await writeAtomic(join(dir, 'installed.json'), JSON.stringify([...mods.values()]))
      await this.writeUpdates(dir, { ...updates, rejected })
      await this.sweep(dir)
    } finally {
      this.changing.delete(lock)
    }
  }

  // --- from another version of the game -----------------------------------------------------------------------------

  private async readMove(dir: string): Promise<MoveState> {
    const raw = await readFile(join(dir, 'move.json'), 'utf8').then((text): unknown => JSON.parse(text), () => ({}))
    return moveSchema.safeParse(raw).data ?? NOTHING_MOVED
  }
  private async writeMove(dir: string, state: MoveState): Promise<void> {
    await mkdir(dir, { recursive: true })
    await writeAtomic(join(dir, 'move.json'), JSON.stringify(state))
  }

  /** The versions that have mods this one does not, the best first. */
  private async sources(gameDir: string, version: string, target: ReadonlyMap<string, Entry>, state: MoveState): Promise<{ from: string; left: Entry[] }[]> {
    const names = await readdir(this.base(gameDir)).catch(() => [] as string[]), found: { from: string; left: Entry[] }[] = []
    for (const from of nearest(names.filter((name) => name !== version && versionIdSchema.safeParse(name).success), version)) {
      // A list that cannot be read is a trouble of that version.
      const left = leftOf(await this.read(this.dir(gameDir, from)).catch(() => new Map<string, Entry>()), target, state)
      if (left.length) found.push({ from, left })
    }
    return found
  }

  /** What is there to be moved from `from`, or from the best version, with what has been waiting for its release. */
  private async movable(gameDir: string, version: string, from?: string): Promise<{ target: Map<string, Entry>; state: MoveState; from: string; sources: string[]; left: Entry[]; waiting: Entry[] } | null> {
    if (!Object.hasOwn(SKIN_PINS.profiles, version)) return null
    const dir = this.dir(gameDir, version), target = await this.read(dir), state = await this.readMove(dir), sources = await this.sources(gameDir, version, target, state)
    const source = sources.find((one) => one.from === from) ?? sources[0], left = source?.left ?? []
    // The mod may have changed there since then.
    const waiting = state.waiting.filter(({ id }) => !target.has(id)).map((one) => left.find(({ id }) => id === one.id) ?? one), name = source?.from ?? state.from
    if (!name || !(left.length || waiting.length)) return null
    return { target, state, from: name, sources: sources.map((one) => one.from), left: [...left, ...waiting.filter((one) => !left.includes(one))], waiting }
  }

  private readonly find = (target: ReadonlyMap<string, Entry>, version: string, left: readonly Entry[], limits: UpdateLimits, signal?: AbortSignal): Promise<Moves> =>
    findMoves({ modrinth: this.source, plugins: this.plugins }, version, target, left, limits, signal)

  /** Whether there is something to move to this version. Names only what can be moved now, and asks about that once in a while. */
  async moveOffer(gameDir: string, version: string): Promise<ModMoveOffer | null> {
    const found = await this.movable(gameDir, version)
    if (!found) return null
    const { target, state, from, left, waiting } = found, first = !target.size && !state.moved.length, about = state.hidden ? [] : first ? left : waiting
    if (!about.length) return { from, first, ready: [] }
    const dir = this.dir(gameDir, version), file = join(dir, 'ready.json'), key = createHash('sha256').update(JSON.stringify([...target.keys(), '', ...about.map(({ id, hash }) => id + hash)])).digest('hex')
    let known: Ready | undefined = await readFile(file, 'utf8').then((text) => readySchema.safeParse(JSON.parse(text)).data, () => undefined)
    const wait = known ? known.next - this.now() : 0
    if (!known || known.key !== key || wait <= 0 || wait > CHECK_EVERY) {
      const answer = await this.find(target, version, about, this.limits).catch(() => null)
      known = { key, next: this.now() + (answer && !answer.unknown.size ? CHECK_EVERY : CHECK_AGAIN), ready: answer?.units.map(({ current, next }) => ({ id: current.id, versionId: next.entry.versionId })) ?? [] }
      await mkdir(dir, { recursive: true }).then(() => writeAtomic(file, JSON.stringify(known))).catch(() => undefined)
    }
    const news = known.ready.filter(({ versionId }) => !state.tried.includes(versionId))
    return { from, first, ready: about.filter(({ id }) => news.some((one) => one.id === id)).map(({ title }) => title) }
  }

  /** No more words about it: about any mod while nothing has been moved here, later about those that are offered now. */
  async hideMove(gameDir: string, version: string): Promise<void> {
    const found = await this.movable(gameDir, version)
    if (!found) return
    const { target, state } = found, dir = this.dir(gameDir, version)
    if (!target.size && !state.moved.length) return this.writeMove(dir, { ...state, hidden: true })
    const known = await readFile(join(dir, 'ready.json'), 'utf8').then((text) => readySchema.safeParse(JSON.parse(text)).data, () => undefined)
    await this.writeMove(dir, { ...state, waiting: state.waiting.filter(({ id }) => !known?.ready.some((one) => one.id === id)) })
  }

  /** The player waits for the answer, so it has more time than a start gives. */
  private readonly patient = (): UpdateLimits => ({ catalogMs: this.limits.needsMs, needsMs: 4 * this.limits.needsMs, quietMs: this.limits.quietMs })

  private async planMove(gameDir: string, version: string, from: string | undefined, signal?: AbortSignal) {
    const found = await this.movable(gameDir, version, from)
    if (!found) throw unavailable()
    const { units, unknown } = await this.find(found.target, version, found.left, this.patient(), signal)
    const iris = found.target.get(IRIS_ID)?.enabled || units.some(({ current }) => current.id === IRIS_ID && current.enabled)
    const packs = iris ? [...(await this.readPacks(gameDir, 'shader')).values()].filter(({ versions }) => versions.includes(found.from) && !versions.includes(version)) : []
    // The file is the same for every version, so only its author can say that it fits this one too.
    const known = await within(this.patient().catalogMs, signal, () => this.source.byHash(packs.map(({ hash }) => hash), 'shader'))
    return { ...found, units, unknown, shaders: packs.filter(({ hash }) => { const one = known.get(hash); return one && compatibleMod(one.version, version, 'shader') }) }
  }

  /** What a move would bring. Changes nothing, only remembers what to wait for when there is nothing to move yet. */
  async movePlan(gameDir: string, version: string, from?: string): Promise<ModMove> {
    const { left, units, unknown, shaders, sources, state, ...plan } = await this.planMove(gameDir, version, from), ready = new Set(units.map(({ current }) => current.id))
    if (!units.length) await this.writeMove(this.dir(gameDir, version), { ...state, from: plan.from, waiting: left }).catch(() => undefined)
    return {
      from: plan.from, sources, shaders: shaders.map(({ title }) => title), needs: [...new Set(units.flatMap(({ needs }) => needs.map(({ entry }) => entry.title)))],
      items: left.map((one) => moving(one, ready.has(one.id) ? 'ready' : unknown.has(one.id) ? 'unknown' : 'later')),
    }
  }

  /**
   * Brings the mods of another version: everything that has a release for this one and works together. What is already here stays as it is, and
   * the other version is only read. The list changes at once, after every file has been checked, so a failure changes nothing.
   */
  move(gameDir: string, version: string, from?: string): Promise<ModMove> {
    const lock = this.base(gameDir)
    if (this.changing.has(lock)) return Promise.reject(new LauncherError('ALREADY_RUNNING'))
    this.changing.add(lock)
    const stop = new AbortController(), done = this.moveAll(gameDir, version, from, stop.signal).catch((e: unknown) => {
      throw stop.signal.aborted ? new LauncherError('CANCELLED') : e
    }).finally(() => { this.changing.delete(lock); this.moving.delete(lock) })
    this.moving.set(lock, { stop, done })
    return done
  }

  stopMove(gameDir: string): void { this.moving.get(this.base(gameDir))?.stop.abort() }

  private async moveAll(gameDir: string, version: string, asked: string | undefined, signal: AbortSignal): Promise<ModMove> {
    const { target, state, from, sources, left, units, unknown, shaders } = await this.planMove(gameDir, version, asked, signal), dir = this.dir(gameDir, version), stage = randomUUID()
    const load = transfer(filesOf(units), this.limits.quietMs, { signal, progress: () => undefined, failed: () => undefined }), temp = ({ entry }: { entry: Entry }) => `${jarPath(dir, entry)}.${stage}.tmp`
    try {
      await mkdir(dir, { recursive: true })
      const { taken, files } = await tryOn(units, 'server-mod', version, { path: temp, now: async () => null, load, fixed: await this.jars(gameDir, dir, version, target.values()), off: [], parked: true })
      const came = new Set(taken.map(({ current }) => current.id)), packs = came.has(IRIS_ID) || target.has(IRIS_ID) ? shaders : []
      if (files.length) {
        const mods = new Map([...target, ...files.map(({ entry }) => [entry.id, entry] as const)])
        if (mods.size > MAX_MODS) throw unavailable()
        signal.throwIfAborted()
        for (const file of files) await rename(temp(file), jarPath(dir, file.entry))
        await writeAtomic(join(dir, 'installed.json'), JSON.stringify([...mods.values()]))
      }
      // The mods are here already: what follows must not call the move a failure.
      const marked = packs.length ? await this.markShaders(gameDir, version, packs).then(() => packs, () => []) : []
      await this.writeMove(dir, {
        hidden: false, from, moved: [...new Set([...state.moved, ...came])], waiting: left.filter(({ id }) => !came.has(id)),
        tried: units.filter((unit) => !taken.includes(unit)).map(({ next }) => next.entry.versionId),
      }).catch(() => undefined)
      const stayed = new Set(units.map(({ current }) => current.id))
      return {
        from, sources, shaders: marked.map(({ title }) => title), needs: files.filter(({ entry }) => !came.has(entry.id)).map(({ entry }) => entry.title),
        items: left.map((one) => moving(one, came.has(one.id) ? 'moved' : stayed.has(one.id) ? 'clash' : unknown.has(one.id) ? 'unknown' : 'later')),
      }
    } catch (e) {
      // The silence itself says nothing about its reason.
      throw load.signal.aborted ? new LauncherError('NETWORK_OFFLINE', { cause: e }) : e
    } finally {
      load.end()
      await this.sweep(dir)
    }
  }

  /** The file is already in its folder, and Iris keeps its choice for all versions. */
  private async markShaders(gameDir: string, version: string, shaders: readonly PackEntry[]): Promise<void> {
    const packs = await this.readPacks(gameDir, 'shader')
    for (const { id } of shaders) { const pack = packs.get(id); if (pack) packs.set(id, { ...pack, versions: [...new Set([...pack.versions, version])] }) }
    await writeAtomic(join(this.base(gameDir), PACKS.shader.manifest), JSON.stringify([...packs.values()]))
  }

  /** What the game would be started with. */
  private async jars(gameDir: string, dir: string, version: string, mods: Iterable<Entry>): Promise<JarInfo[]> {
    const folder = join(gameDir, 'mods'), names = await readdir(folder).catch(() => [] as string[]), off = this.turnedOff(gameDir, version)
    const own = names.filter((name) => name.endsWith('.jar') && !name.startsWith('.')).map((name) => ({ path: join(folder, name), own: true }))
    const jars: JarInfo[] = []
    for (const { path, own: theirs } of [...[...mods].filter((item) => item.enabled).map((item) => ({ path: jarPath(dir, item), own: false })), ...own]) {
      const bytes = await readFile(path).catch(() => null)
      if (!bytes || (theirs && off.size && off.has(createHash('sha512').update(bytes).digest('hex')))) continue
      const info = readJar(bytes, 'server-mod')
      if (info) jars.push(info)
    }
    return jars
  }

  private async putOnShelf(jar: string, sha512: string): Promise<void> {
    if (!this.shelf) return
    const place = join(this.shelf, `${sha512}.jar`), temp = join(this.shelf, `${randomUUID()}.tmp`)
    await mkdir(this.shelf, { recursive: true })
    try {
      await copyFile(jar, temp)
      await rename(temp, place)
    } catch (e) {
      // There is nothing to keep of a file that is gone.
      if (!missing(e)) throw e
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
  }

  /** `latest` — a plugin of MC World that is already here gets its newest version; `auto` — by itself, before a start. */
  private async install(gameDir: string, dir: string, gameVersion: string, id: string, mods: Map<string, Entry>, latest = false, auto?: { plugins: PluginSource; watch: UpdateWatch }): Promise<void> {
    const slug = latest ? pluginSlug(id) : null, sources = { modrinth: this.source, plugins: auto?.plugins ?? this.plugins }, before = mods.get(id), was = [...mods.values()], loose: Loose[] = []
    const plan = () => (slug === null ? addProject(sources, 'mod', gameVersion, id, mods, loose) : addPlugin(sources, 'mod', gameVersion, slug, mods, loose))
    const downloads = auto ? await within(this.limits.needsMs, auto.watch.signal, plan) : await plan()
    const load = auto && transfer(downloads, this.limits.quietMs, auto.watch)
    await mkdir(dir, { recursive: true })
    const staged: string[] = []
    try {
      for (const { entry, fetch } of downloads) {
        const jar = jarPath(dir, entry)
        const temp = `${jar}.${randomUUID()}.tmp`
        staged.push(temp)
        entry.hash = await fetch(temp, load)
        // Modrinth has looked at its files itself.
        if (pluginSlug(entry.id) !== null && !readJar(await readFile(temp), 'server-mod')) throw unavailable()
        await rename(temp, jar)
        staged.push(jar)
      }
      const infos = new Map<Entry, JarInfo | null>()
      for (const entry of new Set(loose.flatMap(({ needer, needed }) => [needer, needed]))) infos.set(entry, await readFile(jarPath(dir, entry)).then((bytes) => readJar(bytes, 'server-mod'), () => null))
      mustAgree(loose, (entry) => infos.get(entry))
      const then = await this.jars(gameDir, dir, gameVersion, was), jars = await this.jars(gameDir, dir, gameVersion, mods.values())
      if (auto) mustFit(then, jars, gameVersion)
      else {
        const other = clash(then, jars, gameVersion)
        if (other) throw conflict(other.name)
      }
      const next = mods.get(id), replaced = before && before.versionId !== next?.versionId
      // Only what a server may need in the game too.
      if (replaced && next?.friends) await this.putOnShelf(jarPath(dir, before), before.hash)
      auto?.watch.signal?.throwIfAborted()
      await writeAtomic(join(dir, 'installed.json'), JSON.stringify([...mods.values()]))
      if (replaced) await rm(jarPath(dir, before), { force: true }).catch(() => undefined)
    } catch (error) {
      await Promise.allSettled(staged.map((file) => rm(file, { force: true })))
      throw error
    } finally {
      load?.end()
    }
  }

  /** As the switch in the catalog does it. */
  async disableFile(gameDir: string, version: string, path: string): Promise<void> {
    const dir = this.dir(gameDir, version), entry = [...(await this.read(dir)).values()].find((item) => jarPath(dir, item) === path)
    if (!entry) throw unavailable()
    await this.change(gameDir, { kind: 'mod', version, id: entry.id, action: 'disable' })
  }

  /** The JARs a game of this version gets from the catalog, before anybody has checked them. */
  async enabledFiles(gameDir: string, version: string): Promise<string[]> {
    const dir = this.dir(gameDir, version)
    return [...(await this.read(dir)).values()].filter((item) => item.enabled).map((item) => jarPath(dir, item))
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
    return { fabricId: fabric.id, modsFile: await writeModsFile(gameDir, join(dir, 'enabled.txt'), paths) }
  }
}
