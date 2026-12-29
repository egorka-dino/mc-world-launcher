import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, readFile, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import type { AddonChange, AddonMismatch, ServerAddon } from '@shared/addons'
import { LauncherError, isLauncherError } from '@shared/errors'
import { modIdSchema, pluginSlug } from '@shared/mods'
import type { AddonKind } from '@shared/mods'
import { MAX_FRIEND_MODS, friendModSchema } from '@shared/friendMods'
import type { FriendMod, OwnServerMod } from '@shared/friendMods'
import type { AddonMove, AddonServer, AddonsPort, ConfigOwner, UpdateWatch } from '@core/services/Addons'
import { MAX_MODS, addPlugin, addProject, conflict, installedSchema, missing as absent, requires, unavailable, writeAtomic } from '../minecraft/modSet'
import type { Download, Loose, ModEntry, PluginSource } from '../minecraft/modSet'
import { clash, filesOf, findUnits, mustAgree, nameProjects, newerVersions, tryOn } from '../minecraft/modrinthUpdate'
import { UPDATE_LIMITS, mustFit, otherVersions, transfer, within } from '../minecraft/pluginUpdate'
import { modHashSchema } from '../minecraft/modrinth'
import type { Modrinth } from '../minecraft/modrinth'
import { BUILT_IN, readJar } from './jarInfo'
import type { JarInfo } from './jarInfo'
import { gamesOf, suits, tooNew, wrongGame } from './gameVersions'
import { isHeld, patiently, realFolder as plainFolder } from './ownServerFiles'
import { MOB_PLUGINS, PLUGINS, mobPluginOf } from './paperServer'
import { blamed } from './startFailure'

export const ADDONS_MANIFEST = 'mc-world-addons.json'
const MANIFEST = ADDONS_MANIFEST
/** Checked files wait here until the server is not working. In the folder of the server, so they only have to be renamed. */
const STAGE = '.mc-world-addons'
const FOLDER: Record<AddonKind, string> = { plugin: PLUGINS, 'server-mod': 'mods' }
const MAX_FILE = 256 * 1024 * 1024
/** How long the answer of Modrinth about newer versions is good. */
const ASK_EVERY = 3_600_000
/** Fabric and Paper load only `.jar`; the others are turned off. `.2.disabled` — the name was taken (see `putAside`). */
const ON = /\.jar$/, OFF = /\.jar(?:\.\d+)?\.disabled$/
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i

/** Never leads out of a folder, whoever has written the manifest. */
const nameSchema = z.string().min(1).max(255).refine((name) => !/[\\/:\0]/.test(name) && name !== '.' && name !== '..')
const itemSchema = z.object({ hash: modHashSchema, file: nameSchema, project: installedSchema.omit({ hash: true, enabled: true }).optional() })
const changeSchema = z.object({ staged: z.boolean(), from: nameSchema, hash: modHashSchema, to: nameSchema.nullable() })
/**
 * `items` — what the launcher has put here; `changes` — what is decided but not yet done with the files; `held` — the versions on Modrinth
 * that did not work with the rest at the latest try.
 */
const manifestSchema = z.object({ items: z.array(itemSchema).max(4 * MAX_MODS), changes: z.array(changeSchema).max(8 * MAX_MODS), held: z.array(modIdSchema).optional() })
type Manifest = z.infer<typeof manifestSchema>
type Item = Manifest['items'][number]
type Change = Manifest['changes'][number]

interface Read { hash: string; info: JarInfo | null }
/** A file as it will be after the changes. */
interface Found extends Read { file: string; staged: boolean; from: string; item?: Item | undefined }

const fold = (name: string): string => name.normalize('NFC').toLowerCase()
const baseOf = (name: string): string => name.replace(/(?:\.\d+)?\.disabled$/, '')
const isOn = (found: Found): boolean => ON.test(found.file)
const titleOf = (found: Found): string => pinnedOf(found)?.title ?? found.item?.project?.title ?? found.info?.name ?? baseOf(found.file)
const pinnedOf = (found: Found) => MOB_PLUGINS.find(({ file, sha512 }) => file === found.file && sha512 === found.hash)
const answersTo = (info: JarInfo | null, id: string): boolean => info !== null && (info.ids.includes(id.toLowerCase()) || info.inside.includes(id.toLowerCase()))
const sameThing = (a: JarInfo | null, b: JarInfo | null): boolean => a !== null && b !== null && a.ids.some((id) => b.ids.includes(id))
const entryOf = (found: Found): ModEntry | undefined => found.item?.project && { ...found.item.project, hash: found.hash, enabled: isOn(found) }
const twice = (name: string): LauncherError => new LauncherError('ADDON_DUPLICATE', { params: { name } })
const locked = (name: string): LauncherError => new LauncherError('ADDON_LOCKED', { params: { name } })

/** A link could lead out of the server. */
const realFolder = (dir: string, parts: string[]): Promise<string> => plainFolder(dir, parts).catch((e: unknown) => {
  throw isLauncherError(e) ? new LauncherError('INVALID_INPUT', { details: 'a folder of the server is a link' }) : e
})

/** A name of a JAR that is the same on every disk and cannot lead anywhere; `spare` — when there is nothing to keep of it. */
function jarName(wish: string, spare: string): string {
  const name = basename(wish.replace(/\\/g, '/')).normalize('NFC').replace(/\.jar$/i, '.jar')
  return /^[\p{L}\p{N}_][\p{L}\p{N} _.()+[\]-]{0,150}\.jar$/u.test(name) && !DEVICE.test(name) ? name : `addon-${spare.replace(/[^\w-]+/g, '_').slice(0, 60)}.jar`
}

/** `x.jar`, `x-2.jar`… or `x.jar.disabled`, `x.jar.2.disabled`… */
function freeName(base: string, on: boolean, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const name = on ? (n === 1 ? base : base.replace(ON, `-${n}.jar`)) : `${base}${n === 1 ? '' : `.${n}`}.disabled`
    if (!taken.has(fold(name))) return name
  }
}

/** The plugins and mods of own servers, each with a list of its own in the folder of the server. */
export class ServerAddons implements AddonsPort {
  private readonly queue = new Map<string, Promise<unknown>>()
  private readonly busy = new Set<string>()
  private readonly known = new Map<string, Read & { stamp: string }>()

  /** `source` — Modrinth, `plugins` — the MC World catalog, `retryMs` — how long Windows may hold a file after the end of the server. */
  constructor(private readonly source: Modrinth, private readonly retryMs = 5000, private readonly plugins?: PluginSource, private readonly limits = UPDATE_LIMITS) {}

  // --- reading ----------------------------------------------------------------------------------------------------

  /** One at a time in every folder. */
  private locked<T>(dir: string, work: () => Promise<T>): Promise<T> {
    const run = (this.queue.get(dir) ?? Promise.resolve()).then(work, work)
    this.queue.set(dir, run.catch(() => undefined))
    return run
  }

  private async manifest(dir: string): Promise<Manifest> {
    const text = await readFile(join(dir, MANIFEST), 'utf8').catch((e: unknown) => { if (!absent(e)) throw e; return null })
    if (text === null) return { items: [], changes: [] }
    try {
      return manifestSchema.parse(JSON.parse(text))
    } catch {
      // Spoiled by hand. Every file then counts as put by the owner, and none is removed.
      return { items: [], changes: [] }
    }
  }

  private async read(path: string, kind: AddonKind): Promise<Read | null> {
    try {
      const stat = await lstat(path)
      if (!stat.isFile() || stat.size > MAX_FILE) return null
      const stamp = [kind, stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join()
      const known = this.known.get(path)
      if (known?.stamp === stamp) return known
      const bytes = await readFile(path)
      const now = { stamp, hash: createHash('sha512').update(bytes).digest('hex'), info: readJar(bytes, kind) }
      this.known.set(path, now)
      return now
    } catch (e) {
      if (absent(e)) return null
      throw e
    }
  }

  /** Every plain file with a JAR in the folder, as if the changes were already done. Links are not followed. */
  private async view({ dir, kind }: AddonServer, { items, changes }: Manifest): Promise<Found[]> {
    const folder = join(dir, FOLDER[kind]), found: Found[] = []
    const names = (await lstat(folder).catch(() => null))?.isDirectory() ? (await readdir(folder)).filter((name) => ON.test(name) || OFF.test(name)).sort() : []
    const add = async (staged: boolean, from: string, path: string) => {
      const read = await this.read(path, kind)
      const change = read && changes.find((c) => c.staged === staged && c.from === from && c.hash === read.hash)
      if (read && change?.to !== null) found.push({ file: change?.to ?? from, staged, from, hash: read.hash, info: read.info })
    }
    for (const name of names) await add(false, name, join(folder, name))
    for (const change of changes) if (change.staged) await add(true, change.from, join(dir, STAGE, change.from))
    // The launcher answers for one file, not for the copies somebody has made of it.
    for (const item of items) {
      const same = found.filter((f) => f.hash === item.hash && !f.item)
      const one = same.find((f) => baseOf(f.file) === item.file) ?? same[0]
      if (one) one.item = item
    }
    return found
  }

  async list(server: AddonServer): Promise<ServerAddon[]> {
    const found = await this.locked(server.dir, async () => this.view(server, await this.manifest(server.dir)))
    const on = found.filter(isOn)
    return found.map((f): ServerAddon => {
      const { project } = f.item ?? {}, pinned = server.mobs ? pinnedOf(f) : undefined
      return {
        file: f.file, id: pinned?.project ?? project?.id ?? null, title: titleOf(f), description: project?.description ?? f.info?.description ?? '',
        icon: project?.icon ?? null, version: project?.version ?? f.info?.version ?? '', enabled: isOn(f),
        source: pinned ? 'launcher' : !f.item ? 'own' : !project ? 'file' : pluginSlug(project.id) === null ? 'modrinth' : 'mcworld', friends: project?.friends === true,
        missing: isOn(f) ? this.missing(f, on) : [], ...(!pinned && project && pluginSlug(project.id) === null ? { pinned: project.pinned === true } : {}),
      }
    }).sort((a, b) => Number(b.source === 'launcher') - Number(a.source === 'launcher') || a.title.localeCompare(b.title, 'ru'))
  }

  async owners(server: AddonServer): Promise<ConfigOwner[]> {
    const found = await this.locked(server.dir, async () => this.view(server, await this.manifest(server.dir)))
    return found.map((f) => ({ key: f.file, ids: f.info?.ids ?? [], name: f.info?.name ?? '', enabled: isOn(f), locked: server.mobs && pinnedOf(f) !== undefined, files: f.item?.project?.config }))
  }

  /**
   * Everything that works in the game too, whether Modrinth calls it required for the game or not: a mod may add things to the registries, and
   * then nobody gets in without it. Only what is certainly for the server alone stays out, unless one of the others cannot start without it.
   */
  async forFriends(server: AddonServer): Promise<FriendMod[] | null> {
    if (server.kind !== 'server-mod') return null
    const found = await this.locked(server.dir, async () => this.view(server, await this.manifest(server.dir)))
    const on = found.flatMap((f) => (isOn(f) && f.info && !f.info.client && !f.info.server ? [{ ...f, info: f.info }] : []))
    // Without Modrinth the list is only longer than it has to be.
    const known = await this.source.byHash(on.map((f) => f.hash)).catch(() => new Map<string, never>())
    const alone = await this.source.serverOnly([...new Set([...known.values()].map(({ version }) => version.project_id))]).catch(() => new Set<string>())
    const serverOnly = (f: Found): boolean => {
      const project = f.item?.project, version = known.get(f.hash)?.version
      return version ? alone.has(version.project_id) : project !== undefined && pluginSlug(project.id) !== null && project.friends !== true
    }
    const needed = new Set(on.filter((f) => !serverOnly(f)))
    // A set grows while it is walked, so the needs of the needs come too.
    for (const f of needed) for (const id of f.info.needs) {
      if (![...needed].some((other) => answersTo(other.info, id))) for (const other of on) if (answersTo(other.info, id)) needed.add(other)
    }
    return [...needed].flatMap((f) => {
      const version = known.get(f.hash)?.version
      const mod = friendModSchema.safeParse({ id: f.info.ids[0], name: f.info.name, version: f.info.version, sha512: f.hash, project: version?.project_id ?? null, versionId: version?.id ?? null })
      return mod.success ? [mod.data] : []
    }).slice(0, MAX_FRIEND_MODS)
  }

  async fromCatalog(server: AddonServer): Promise<OwnServerMod[]> {
    if (server.kind !== 'server-mod') return []
    const found = await this.locked(server.dir, async () => this.view(server, await this.manifest(server.dir)))
    return found.flatMap(({ file, hash, info, item }) => {
      if (!ON.test(file) || !info || item?.project?.friends !== true) return []
      const mod = friendModSchema.safeParse({ id: info.ids[0], name: info.name, version: info.version, sha512: hash })
      return mod.success ? [{ ...mod.data, path: join(server.dir, FOLDER[server.kind], file) }] : []
    }).slice(0, MAX_FRIEND_MODS)
  }

  private missing(one: Found, on: Found[]): string[] {
    return (one.info?.needs ?? []).filter((id) => !BUILT_IN.has(id.toLowerCase()) && !on.some((f) => answersTo(f.info, id)))
  }

  async pending({ dir }: AddonServer): Promise<boolean> {
    return (await this.locked(dir, () => this.manifest(dir))).changes.length > 0
  }

  async culprit(server: AddonServer, log: readonly string[]): Promise<{ file: string; title: string } | null> {
    const { ids, files } = blamed(server.kind, log)
    if (!ids.length && !files.length) return null
    const found = await this.locked(server.dir, async () => this.view(server, await this.manifest(server.dir)))
    const guilty = found.filter((f) => isOn(f) && (files.includes(f.file) || ids.some((id) => answersTo(f.info, id))))
    const [one] = guilty
    // Two names are a guess, and the pinned plugins cannot be turned off.
    return one && guilty.length === 1 && !(server.mobs && pinnedOf(one)) ? { file: one.file, title: titleOf(one) } : null
  }

  // --- changing ---------------------------------------------------------------------------------------------------

  /** One change of a server at a time; leaves nothing of a failed one. */
  private async exclusive(server: AddonServer, work: () => Promise<void>): Promise<void> {
    if (this.busy.has(server.dir)) throw new LauncherError('SERVER_BUSY')
    this.busy.add(server.dir)
    try {
      await work()
    } finally {
      this.busy.delete(server.dir)
      await this.locked(server.dir, () => this.sweep(server.dir)).catch(() => undefined)
    }
  }

  private async write(dir: string, manifest: Manifest): Promise<void> {
    await writeAtomic(join(dir, MANIFEST), JSON.stringify({ held: (await this.manifest(dir)).held, ...manifest } satisfies Manifest))
  }

  /** Writes the decision down, then does it, unless the server works. */
  private async commit(server: AddonServer, manifest: Manifest, idle: () => boolean): Promise<void> {
    // The folder is looked at before anything is promised.
    await realFolder(server.dir, [FOLDER[server.kind]])
    await this.write(server.dir, manifest)
    if (!idle()) return
    // Windows may still hold the files. The decision is written down, and the next start does the rest.
    await this.apply(server).catch((e: unknown) => { if (!isLauncherError(e) || e.code !== 'SERVER_BUSY') throw e })
  }

  settle(server: AddonServer): Promise<AddonMove[]> {
    return this.locked(server.dir, () => this.apply(server))
  }

  /** May be repeated after any failure: what is done is no longer there under its old name. */
  private async apply({ dir, kind }: AddonServer): Promise<AddonMove[]> {
    const manifest = await this.manifest(dir), { changes } = manifest
    if (!changes.length) return []
    const folder = await realFolder(dir, [FOLDER[kind]]), stage = await realFolder(dir, [STAGE]), moves: AddonMove[] = []
    // Whatever gives a place up goes first.
    const order = (c: Change) => (c.to === null ? 0 : c.staged ? 3 : ON.test(c.to) ? 2 : 1)
    try {
      for (const change of [...changes].sort((a, b) => order(a) - order(b))) {
        const from = join(change.staged ? stage : folder, change.from)
        // Already done, or the owner has put another file there meanwhile.
        if ((await this.read(from, kind))?.hash !== change.hash) continue
        if (change.to === null) await patiently(this.retryMs, () => rm(from))
        else {
          // A file that has come since then is not written over.
          const taken = new Set((await readdir(folder)).filter((name) => change.staged || name !== change.from).map(fold))
          const to = freeName(baseOf(change.to), ON.test(change.to), taken)
          await patiently(this.retryMs, () => rename(from, join(folder, to)))
          if (!change.staged) moves.push([change.from, to])
          continue
        }
        if (!change.staged) moves.push([change.from, null])
      }
    } catch (e) {
      if (isHeld(e)) throw new LauncherError('SERVER_BUSY', { cause: e, details: 'a file of the server is still open' })
      throw e
    }
    const here = new Set((await this.view({ dir, kind, version: '', mobs: false }, { items: [], changes: [] })).map((f) => f.hash))
    await this.write(dir, { items: manifest.items.filter((item) => here.has(item.hash)), changes: [] })
    if (!this.busy.has(dir)) await this.sweep(dir)
    return moves
  }

  /** What a failed or interrupted installation has left. */
  private async sweep(dir: string): Promise<void> {
    const stage = join(dir, STAGE)
    if (!(await lstat(stage).catch(() => null))?.isDirectory()) return
    const { changes } = await this.manifest(dir)
    if (!changes.some((c) => c.staged)) return rm(stage, { recursive: true, force: true })
    for (const name of await readdir(stage)) if (!changes.some((c) => c.staged && c.from === name)) await rm(join(stage, name), { recursive: true, force: true })
  }

  /** The changes with one more: `to` — the name a file must have in the end, null — it must go. */
  private changed(changes: Change[], found: Found, to: string | null): Change[] {
    const rest = changes.filter((c) => c.staged !== found.staged || c.from !== found.from)
    // Back to what is on the disk, or a file that has never got there.
    if (found.staged ? to === null : to === found.from) return rest
    return [...rest, { staged: found.staged, from: found.from, hash: found.hash, to }]
  }

  async change(server: AddonServer, change: AddonChange, idle: () => boolean): Promise<void> {
    await this.exclusive(server, async () => {
      if (change.action === 'install') return this.install(server, change.project, idle, true)
      const project = await this.locked(server.dir, async () => {
        const manifest = await this.manifest(server.dir), found = await this.view(server, manifest)
        const one = found.find((f) => f.file === change.file)
        if (!one) throw new LauncherError('INVALID_INPUT', { details: 'no such file on the server' })
        const title = titleOf(one), others = found.filter((f) => f !== one), taken = new Set(others.map((f) => fold(f.file)))
        if (server.mobs && pinnedOf(one)) throw locked(title)
        if (change.action === 'pin' || change.action === 'unpin') {
          const { item } = one, pinned = change.action === 'pin'
          if (!item?.project || pluginSlug(item.project.id) !== null) throw new LauncherError('INVALID_INPUT', { details: 'there is no version to keep' })
          // Only a note of the launcher: a working server does not care.
          return this.write(server.dir, { items: manifest.items.map((other) => (other === item ? { ...item, project: { ...item.project!, pinned } } : other)), changes: manifest.changes })
        }
        let to: string | null
        if (change.action === 'enable') {
          if (isOn(one)) return
          if (server.mobs && mobPluginOf(baseOf(one.file), one.info)) throw locked(title)
          const twin = others.find((f) => isOn(f) && sameThing(f.info, one.info))
          if (twin) throw twice(titleOf(twin))
          // With everything it requires, as at the installation.
          if (one.item?.project) return one.item.project.id
          to = freeName(baseOf(one.file), true, taken)
        } else {
          if (change.action === 'remove' && !one.item) throw new LauncherError('INVALID_INPUT', { details: 'the owner has put this file there' })
          if (isOn(one)) this.notNeeded(one, others.filter(isOn))
          else if (change.action === 'disable') return
          to = change.action === 'remove' ? null : freeName(baseOf(one.file), false, taken)
        }
        const items = to === null && one.staged ? manifest.items.filter((item) => item !== one.item) : manifest.items
        await this.commit(server, { items, changes: this.changed(manifest.changes, one, to) }, idle)
      })
      if (project) await this.install(server, project, idle)
    })
  }

  private notNeeded(one: Found, on: Found[]): void {
    const entry = entryOf(one)
    const dependent = on.find((f) =>
      (entry && f.item?.project?.dependencies.some((dep) => dep.dependency_type === 'required' && requires(dep, entry))) ||
      f.info?.needs.some((id) => answersTo(one.info, id) && !on.some((other) => other !== f && answersTo(other.info, id))))
    if (dependent) throw conflict(titleOf(dependent))
  }

  /** The projects on the server, with the pinned plugins in place of any other version of them. */
  private projects(server: AddonServer, found: Found[]): Map<string, ModEntry> {
    const all = new Map<string, ModEntry>()
    for (const f of found) {
      const entry = entryOf(f)
      if (entry && (isOn(f) || !all.has(entry.id))) all.set(entry.id, entry)
    }
    if (server.mobs) for (const { project, versionId, title, sha512 } of MOB_PLUGINS) {
      if (project) all.set(project, { id: project, versionId, title, hash: sha512, description: '', icon: null, downloads: 0, version: '', enabled: true, dependencies: [], pinned: true })
    }
    return all
  }

  async update(server: AddonServer, watch: UpdateWatch): Promise<void> {
    const { dir, kind, version } = server
    const mods = await this.locked(dir, async () => this.projects(server, await this.view(server, await this.manifest(dir))))
    const others = await otherVersions(this.plugins, kind, version, mods.values(), this.limits, watch)
    for (const [at, { id, plugins }] of others.entries()) {
      try {
        const part = { ...watch, progress: (fraction: number) => watch.progress((at + fraction) / others.length) }
        await this.exclusive(server, () => this.install(server, id, () => true, true, { plugins, watch: part }))
      } catch (e) {
        watch.failed(id, e)
      }
    }
  }

  /** The question may be about many servers and screens, but Modrinth hears it once in a while. */
  private readonly asked = new Map<string, { key: string; at: number; found: { title: string; versionId: string }[] }>()

  async newer(server: AddonServer): Promise<string[]> {
    const { dir, kind, version } = server
    const { mods, held } = await this.locked(dir, async () => { const manifest = await this.manifest(dir); return { mods: this.projects(server, await this.view(server, manifest)), held: manifest.held ?? [] } })
    const key = JSON.stringify([...mods.values()].map(({ hash, pinned }) => [hash, pinned === true]).sort()), known = this.asked.get(dir)
    let found = known?.key === key && Date.now() - known.at < ASK_EVERY ? known.found : undefined
    if (!found) {
      found = (await within(this.limits.needsMs, undefined, () => newerVersions(this.source, kind, version, mods.values()))).map(({ current, version: next }) => ({ title: current.title, versionId: next.id }))
      this.asked.set(dir, { key, at: Date.now(), found })
    }
    // One more that is new may make the others fit.
    return found.some(({ versionId }) => !held.includes(versionId)) ? found.map(({ title }) => title) : []
  }

  async renew(server: AddonServer, copy: () => Promise<void>, watch: UpdateWatch): Promise<{ kept: string[] }> {
    const { dir, kind, version } = server, kept: string[] = []
    // The owner has asked for it and waits.
    const limits = { catalogMs: this.limits.needsMs, needsMs: 4 * this.limits.needsMs, quietMs: this.limits.quietMs }
    await this.exclusive(server, async () => {
      const { before, found } = await this.locked(dir, async () => { const manifest = await this.manifest(dir); return { before: manifest, found: await this.view(server, manifest) } })
      if (before.changes.length) throw new LauncherError('SERVER_BUSY')
      const mods = this.projects(server, found), names = new Map([...mods.values()].map(({ id, title }) => [id, title]))
      const units = await findUnits(this.source, kind, version, mods, limits, { ...watch, failed: (id, e) => { kept.push(names.get(id) ?? id); watch.failed(id, e) } })
      if (!units.length) return
      const stage = await realFolder(dir, [STAGE]), load = transfer(filesOf(units), limits.quietMs, watch)
      const temps = new Map<Download, string>(filesOf(units).map((file) => [file, join(stage, `${randomUUID()}.tmp`)]))
      const fileOf = (entry: ModEntry) => found.find((f) => f.item?.project?.id === entry.id && f.hash === entry.hash)
      const rest = (on: boolean) => found.flatMap((f) => (f.info && isOn(f) === on && !units.some(({ current }) => fileOf(current) === f) ? [f.info] : []))
      const { taken, files } = await tryOn(units, kind, version, { path: (file) => temps.get(file)!, now: async (entry) => fileOf(entry)?.info ?? null, fixed: rest(true), off: rest(false), load, suits: (info) => !info.client })
        .finally(() => load.end())
      const held = units.filter((unit) => !taken.includes(unit))
      kept.push(...held.map(({ current }) => current.title))
      if (files.length) {
        const old = taken.flatMap(({ current }) => fileOf(current) ?? []), names = new Set(found.filter((f) => !old.includes(f)).map((f) => fold(f.file)))
        nameProjects(mods)
        let items = before.items.map((item) => { const mod = item.project && mods.get(item.project.id); return item.project && mod?.hash === item.hash ? { ...item, project: { ...item.project, dependencies: mod.dependencies } } : item })
        let changes: Change[] = []
        for (const one of old) changes = this.changed(changes, one, null)
        for (const file of files) {
          const { entry, name } = file, from = `${entry.hash.slice(0, 32)}.jar`, to = freeName(jarName(name, entry.versionId), entry.enabled, names)
          names.add(fold(to))
          await rename(temps.get(file)!, join(stage, from))
          items = [...items.filter((item) => item.hash !== entry.hash), { hash: entry.hash, file: baseOf(to), project: itemSchema.shape.project.parse(entry) }]
          changes.push({ staged: true, from, hash: entry.hash, to })
        }
        watch.signal?.throwIfAborted()
        await copy()
        await this.locked(dir, () => this.swap(server, before, { items, changes }, watch.signal))
      }
      await this.locked(dir, async () => this.write(dir, { ...await this.manifest(dir), held: held.map(({ next }) => next.entry.versionId) }))
    })
    return { kept }
  }

  /** As `commit`, but the server starts right after it: either everything is in its place, or everything is as it was. */
  private async swap(server: AddonServer, before: Manifest, next: Manifest, signal: AbortSignal | undefined): Promise<void> {
    const { dir, kind } = server, folder = await realFolder(dir, [FOLDER[kind]]), stage = await realFolder(dir, [STAGE])
    // What was decided earlier and could not be done yet comes first.
    if (before.changes.length) throw new LauncherError('SERVER_BUSY')
    const was = await this.view(server, before), spare = (hash: string) => join(stage, `${hash.slice(0, 32)}.old`)
    for (const { from, hash, to } of next.changes) if (to === null) await copyFile(join(folder, from), spare(hash))
    signal?.throwIfAborted()
    await this.write(dir, next)
    try {
      await this.apply(server)
    } catch (e) {
      // Until the old list is written again, the next start can still finish the update: every new file goes back to where it waited.
      const now = await this.view(server, { items: [], changes: [] })
      const same = (a: Found, b: Found) => a.file === b.file && a.hash === b.hash
      const extra = now.filter((f) => !was.some((w) => same(f, w))), lost = was.filter((w) => !now.some((f) => same(f, w)))
      for (const f of extra) {
        const change = next.changes.find((c) => c.staged && c.hash === f.hash)
        if (change) await patiently(this.retryMs, () => rename(join(folder, f.file), join(stage, change.from)))
      }
      for (const w of lost) {
        const renamed = extra.find((f) => f.hash === w.hash)
        await patiently(this.retryMs, () => (renamed ? rename(join(folder, renamed.file), join(folder, w.file)) : copyFile(spare(w.hash), join(folder, w.file))))
      }
      await this.write(dir, before)
      throw e
    }
  }

  /** Everything is downloaded and checked beside the server first; only then the list changes, at once. `auto` — by itself, before a start. */
  private async install(server: AddonServer, id: string, idle: () => boolean, latest = false, auto?: { plugins: PluginSource; watch: UpdateWatch }): Promise<void> {
    const { dir, kind } = server
    const pinned = server.mobs && MOB_PLUGINS.find((plugin) => plugin.project === id)
    if (pinned) throw locked(pinned.title)
    const mods = await this.locked(dir, async () => this.projects(server, await this.view(server, await this.manifest(dir))))
    const loose: Loose[] = [], slug = latest ? pluginSlug(id) : null, sources = { modrinth: this.source, plugins: auto?.plugins ?? this.plugins }
    const plan = () => (slug === null ? addProject(sources, kind, server.version, id, mods, loose) : addPlugin(sources, kind, server.version, slug, mods, loose))
    const downloads = auto ? await within(this.limits.needsMs, auto.watch.signal, plan) : await plan()
    const stage = await realFolder(dir, [STAGE]), fresh: { entry: ModEntry; info: JarInfo; name: string; from: string }[] = []
    const load = auto && transfer(downloads, this.limits.quietMs, auto.watch)
    try {
      for (const { entry, name, fetch } of downloads) {
        const temp = join(stage, `${randomUUID()}.tmp`)
        entry.hash = await fetch(temp, load)
        const from = `${entry.hash.slice(0, 32)}.jar`
        const info = (await this.read(temp, kind))?.info
        this.known.delete(temp)
        if (!info) throw unavailable()
        if (info.client) {
          if (entry.id === id) throw unavailable()
          // Only the game loads it, so the server does without it.
          continue
        }
        await rename(temp, join(stage, from))
        fresh.push({ entry, info, name: jarName(name, entry.versionId), from })
      }
    } finally {
      load?.end()
    }

    await this.locked(dir, async () => {
      const manifest = await this.manifest(dir), found = await this.view(server, manifest)
      let { changes } = manifest
      let { items } = manifest
      const taken = new Set(found.map((f) => fold(f.file)))
      const old = found.filter((f) => pluginSlug(f.item?.project?.id ?? '') !== null && fresh.some(({ entry }) => entry.id === f.item!.project!.id && entry.hash !== f.hash))
      const on = found.filter((f) => isOn(f) && !old.includes(f))
      // The earlier version gives its place up together with the arrival of the new one.
      for (const one of old) {
        taken.delete(fold(one.file))
        changes = this.changed(changes, one, null)
        if (one.staged) items = items.filter((item) => item !== one.item)
      }
      // What was there already and has to work now.
      for (const entry of mods.values()) {
        const one = entry.enabled && found.find((f) => f.item?.project?.id === entry.id && f.hash === entry.hash)
        if (!one || isOn(one)) continue
        const twin = on.find((f) => sameThing(f.info, one.info))
        if (twin && entry.id === id) throw twice(titleOf(twin))
        if (twin) continue
        const to = freeName(baseOf(one.file), true, taken)
        taken.add(fold(to))
        changes = this.changed(changes, one, to)
      }
      for (const { entry, info, name, from } of fresh) {
        const root = entry.id === id
        const pin = server.mobs && mobPluginOf(name, info)
        const twin = on.find((f) => sameThing(f.info, info))
        if (root && pin) throw locked(pin.title)
        if (root && twin) throw twice(titleOf(twin))
        // The owner has put what is required there: a second copy would stop the server.
        if (pin || twin) continue
        const file = freeName(name, entry.enabled, taken)
        taken.add(fold(file))
        const { hash } = entry, project = itemSchema.shape.project.parse(entry)
        items = [...items.filter((item) => item.hash !== hash), { hash, file: baseOf(file), project }]
        changes = [...changes.filter((c) => !c.staged || c.from !== from), { staged: true, from, hash, to: file }]
      }
      const then = await this.view(server, { items, changes }), jars = (all: Found[]) => all.flatMap((f) => (isOn(f) && f.info ? [f.info] : []))
      mustAgree(loose, (entry) => then.find((f) => f.item?.project?.id === entry.id && f.hash === entry.hash)?.info)
      if (!auto) {
        const other = clash(jars(found), jars(then), server.version)
        if (other) throw conflict(other.name)
        return this.commit(server, { items, changes }, idle)
      }
      mustFit(jars(found), jars(then), server.version)
      await this.swap(server, manifest, { items, changes }, auto.watch.signal)
    })
  }

  /** What this Minecraft and this file do not agree about; null — nothing is certain, so nothing is said. */
  private async mismatch({ kind, version }: AddonServer, info: JarInfo, hash: string): Promise<AddonMismatch | null> {
    const plugin = kind === 'plugin'
    if (!(plugin ? tooNew(info, version) : wrongGame(info, version))) return null
    const games = plugin ? [{ from: info.api, to: null }] : suits(version, info.ranges['minecraft']) === false ? gamesOf(info.ranges['minecraft']) : []
    // Only a file Modrinth knows itself says for certain which project it is of.
    const better = await within(this.limits.needsMs, undefined, async () => {
      const project = (await this.source.byHash([hash], kind)).get(hash)?.version.project_id
      const latest = project && await this.source.latest(project, version, kind)
      return project && latest ? { project, version: latest.version_number } : null
    }).catch(() => null)
    return { title: info.name, kind, version, games, hash, better }
  }

  async add(server: AddonServer, path: string, idle: () => boolean, agreed?: string): Promise<AddonMismatch | null> {
    let question: AddonMismatch | null = null
    await this.exclusive(server, async () => {
      const { dir, kind } = server, invalid = (details: string) => new LauncherError('ADDON_INVALID', { details })
      const stat = await lstat(path)
      if (!stat.isFile()) throw invalid('not a plain file')
      if (stat.size > MAX_FILE) throw invalid('the file is too big')
      // Read once: what was checked is what is written.
      const bytes = await readFile(path), info = readJar(bytes, kind), hash = createHash('sha512').update(bytes).digest('hex')
      if (!info) throw invalid(kind === 'plugin' ? 'no plugin.yml inside' : 'no fabric.mod.json inside')
      if (info.client) throw invalid('the mod works only in the game')
      const name = jarName(path, info.ids[0]!), from = `${hash.slice(0, 32)}.jar`
      const pin = server.mobs && mobPluginOf(name, info)
      if (pin) throw locked(pin.title)
      const look = async () => {
        const manifest = await this.manifest(dir), found = await this.view(server, manifest)
        const twin = found.find((f) => f.hash === hash || (isOn(f) && sameThing(f.info, info)))
        if (twin) throw twice(titleOf(twin))
        return { manifest, found }
      }
      if (agreed !== hash) {
        await this.locked(dir, look)
        if ((question = await this.mismatch(server, info, hash))) return
      }
      await this.locked(dir, async () => {
        const { manifest, found } = await look()
        await writeAtomic(join(await realFolder(dir, [STAGE]), from), bytes)
        const file = freeName(name, true, new Set(found.map((f) => fold(f.file))))
        const changes = [...manifest.changes.filter((c) => !c.staged || c.from !== from), { staged: true, from, hash, to: file }]
        await this.commit(server, { items: [...manifest.items.filter((item) => item.hash !== hash), { hash, file }], changes }, idle)
      })
    })
    return question
  }
}
