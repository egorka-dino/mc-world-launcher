import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { LauncherError } from '@shared/errors'
import type { FriendMod, JoinMods, OwnServerMod } from '@shared/friendMods'
import type { SkippedMod } from '@shared/mods'
import type { FoundMod, JoinModsPort } from '@core/services/JoinMods'
import type { KeyValueStore } from '@core/ports'
import { OWN_MOD_PREFIX, fabricVersionJson } from '@core/skins'
import { SKIN_PINS } from '@shared/skins'
import { BUILT_IN, readJar } from '../hosting/jarInfo'
import type { JarInfo } from '../hosting/jarInfo'
import { gamesOf, suits, wrongGame } from '../hosting/gameVersions'
import { gameBlames } from '../hosting/startFailure'
import { writeModsFile } from './modCatalog'
import type { ModCatalog } from './modCatalog'
import { compatibleMod, jarFile } from './modrinth'
import type { ModFile, Modrinth } from './modrinth'
import { addToSet, missing as absent, unavailable } from './modSet'

/** By the folder of the game, the version of the game and the SHA-512 of the file. */
const OFF_KEY = 'modsOff'
const offSchema = z.record(z.string(), z.record(z.string(), z.array(z.string())))

/** A mod the player already has: from the catalog, or in `mods/` of the game folder. */
export interface OwnMod { path: string; info: JarInfo; inFolder: boolean; hash: string }
export interface Arrangement {
  /** What the player does not have in this version. */
  add: FriendMod[]
  /** The player's own mods this game starts without. */
  leave: OwnMod[]
}

/** Whether Fabric would take `version` where one of `ranges` is asked for. Yes when it is not clear: the game itself tells it better. */
export const fits = (version: string, ranges: readonly string[] | undefined): boolean => suits(version, ranges) !== false

/**
 * How the player's mods and the mods of a server get on in one game. The version of the server wins there: the player's copy of the same mod
 * steps aside, and so do the player's other mods that cannot work with that version. `extra` only fills gaps. `out` — the player's mods that
 * do not start in this game in any case; whatever needs them goes too, unless something else gives the same.
 */
export function arrange(own: readonly OwnMod[], wanted: readonly FriendMod[], extra: readonly FriendMod[] = [], out: readonly OwnMod[] = []): Arrangement {
  const add: FriendMod[] = [], leave = new Set<OwnMod>(out), changed = new Map<string, string>(), ids = new Set(wanted.map((mod) => mod.id))
  const usable = own.filter((one) => !leave.has(one))
  for (const mod of wanted) {
    const copies = usable.filter((one) => one.info.ids.includes(mod.id)), same = copies.filter((one) => one.info.version === mod.version)
    for (const copy of copies) if (!same.includes(copy)) leave.add(copy)
    if (copies.length > same.length) changed.set(mod.id, mod.version)
    if (!same.length) add.push(mod)
  }
  for (const mod of extra) if (!ids.has(mod.id) && !usable.some((one) => one.info.ids.includes(mod.id))) add.push(mod)
  const given = new Set([...ids, ...add.map((mod) => mod.id)])
  // One that goes may take the next one with it.
  for (let before = -1; before !== leave.size;) {
    before = leave.size
    // Another version of the same mod most likely answers to the same names and has the same mods inside.
    const gone = new Set([...leave].flatMap(({ info }) => (info.ids.some((id) => given.has(id)) ? [] : [...info.ids, ...info.inside])))
    const here = new Set([...given, ...own.filter((one) => !leave.has(one)).flatMap((one) => [...one.info.ids, ...one.info.inside])])
    for (const one of own) {
      if (leave.has(one) || one.info.ids.some((id) => ids.has(id))) continue
      if (Object.entries(one.info.ranges).some(([id, ranges]) => (changed.has(id) ? !fits(changed.get(id)!, ranges) : gone.has(id) && !here.has(id)))) leave.add(one)
    }
  }
  return { add, leave: [...leave] }
}

/** Which of the player's mods a game of this version starts without, and why. `off` — the hashes of what the player has turned off. */
export function skip(own: readonly OwnMod[], game: string, off: ReadonlySet<string>): SkippedMod[] {
  const out = outOf(own, game, off), { leave } = arrange(own, [], [], out)
  const answers = (one: OwnMod, id: string) => one.info.ids.includes(id) || one.info.inside.includes(id)
  return leave.map((one): SkippedMod => {
    const { name, ranges } = one.info, base = { key: one.hash, name }
    if (one.inFolder && off.has(one.hash)) return { ...base, reason: 'off', games: [] }
    if (out.includes(one)) return { ...base, reason: 'version', games: suits(game, ranges['minecraft']) === false ? gamesOf(ranges['minecraft']) : [] }
    const lost = leave.find((other) => other !== one && Object.keys(ranges).some((id) => answers(other, id) && !own.some((third) => !leave.includes(third) && answers(third, id))))
    return { ...base, reason: 'needs', games: [], ...(lost ? { needs: lost.info.name } : {}) }
  })
}

/** What only a server loads does no harm to a game. */
const outOf = (own: readonly OwnMod[], game: string, off: ReadonlySet<string>): OwnMod[] =>
  own.filter((one) => (one.inFolder && off.has(one.hash)) || (!one.info.server && wrongGame(one.info, game)))

const isOurs = (one: OwnMod): boolean => one.inFolder && basename(one.path).startsWith(OWN_MOD_PREFIX)

const letters = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '')
/** The letters of `short` stand in `long` in the same order, and there are few others: `xaerominimap` and `xaeros-minimap`. */
function alike(short: string, long: string): boolean {
  let at = 0
  for (const letter of long) if (letter === short[at]) at++
  return at === short.length && long.length <= short.length * 1.5
}

/**
 * Mods that only a game started for a certain server gets. Every file lies once in a folder of the launcher under its SHA-512, never in the
 * game folder, so nothing of the player's is changed and no other game sees them.
 */
export class JoinModFiles implements JoinModsPort {
  private readonly known = new Map<string, { stamp: string; hash: string; info: JarInfo | null }>()
  /** The latest game started from here, to tell whose fault its end is. */
  private latest: { gameDir: string; version: string; mods: { path: string; info: JarInfo; own?: OwnMod }[] } | null = null

  /** `store` — what the player has turned off in `mods/`: only the launcher knows about it, the file is not changed. */
  constructor(
    private readonly root: string, private readonly catalog: Pick<ModCatalog, 'enabledFiles'>, private readonly source: Modrinth, private readonly gameDir: () => string,
    private readonly store?: KeyValueStore,
  ) {}

  private jar(sha512: string): string { return join(this.root, `${sha512}.jar`) }

  /** Reads every file once, until it changes: the list is asked for whenever the player looks at the window. */
  private async look(path: string): Promise<{ hash: string; info: JarInfo | null } | null> {
    try {
      const { size, mtimeMs, ctimeMs, ino } = await stat(path), stamp = [size, mtimeMs, ctimeMs, ino].join(), known = this.known.get(path)
      if (known?.stamp === stamp) return known
      const bytes = await readFile(path), now = { stamp, hash: createHash('sha512').update(bytes).digest('hex'), info: readJar(bytes, 'server-mod') }
      this.known.set(path, now)
      return now
    } catch {
      // A broken link or a file somebody is writing now.
      return null
    }
  }

  /** `unclear` — the files that say nothing the launcher understands. The game may still understand them. */
  private async own(version: string): Promise<{ own: OwnMod[]; unclear: { path: string; inFolder: boolean }[] }> {
    const gameDir = this.gameDir(), folder = join(gameDir, 'mods')
    const names = await readdir(folder).catch((e: unknown) => { if (!absent(e)) throw e; return [] as string[] })
    const paths = [
      ...(await this.catalog.enabledFiles(gameDir, version)).map((path) => ({ path, inFolder: false })),
      // As Fabric itself looks there.
      ...names.filter((name) => name.endsWith('.jar') && !name.startsWith('.')).sort().map((name) => ({ path: join(folder, name), inFolder: true })),
    ]
    const own: OwnMod[] = [], unclear: typeof paths = []
    for (const one of paths) {
      const found = await this.look(one.path)
      if (found?.info) own.push({ ...one, info: found.info, hash: found.hash })
      else unclear.push(one)
    }
    return { own, unclear }
  }

  // --- what a game starts without -----------------------------------------------------------------------------------

  private offAll(): z.infer<typeof offSchema> { return offSchema.safeParse(this.store?.get(OFF_KEY)).data ?? {} }
  private off(gameDir: string, version: string): Set<string> { return new Set(this.offAll()[gameDir]?.[version]) }
  private setOff(gameDir: string, version: string, hashes: ReadonlySet<string>): void {
    const all = this.offAll()
    this.store?.set(OFF_KEY, { ...all, [gameDir]: { ...all[gameDir], [version]: [...hashes] } })
  }

  /** The launcher answers for its own file in `mods/` and changes it by itself. */
  private out(own: readonly OwnMod[], version: string): OwnMod[] {
    return outOf(own.filter((one) => !isOurs(one)), version, this.off(this.gameDir(), version))
  }

  /** The player's mods a game of this version starts without. */
  async skipped(version: string): Promise<SkippedMod[]> {
    // Without Fabric nobody looks at them at all.
    if (!Object.hasOwn(SKIN_PINS.profiles, version)) return []
    return skip((await this.own(version)).own.filter((one) => !isOurs(one)), version, this.off(this.gameDir(), version))
  }

  /** The hashes of the files in `mods/` that the player has turned off. */
  turnedOff(gameDir: string, version: string): ReadonlySet<string> { return this.off(gameDir, version) }

  turnOn(version: string, hash: string): void {
    const gameDir = this.gameDir(), off = this.off(gameDir, version)
    if (off.delete(hash)) this.setOff(gameDir, version, off)
  }

  private guilty(log: readonly string[]): { gameDir: string; version: string; mod: OwnMod } | null {
    const ids = gameBlames(log)
    if (!this.latest || !ids.length) return null
    const { gameDir, version, mods } = this.latest, found = new Set(ids.map((id) => {
      const owners = mods.filter(({ info }) => info.ids.includes(id)), all = owners.length ? owners : mods.filter(({ info }) => info.inside.includes(id))
      return all.length === 1 ? all[0] : undefined
    }))
    const [one] = found
    // Two names are a guess, and what the launcher or a server has added cannot be turned off.
    return found.size === 1 && one?.own && !isOurs(one.own) ? { gameDir, version, mod: one.own } : null
  }

  /** The mod that did not let the latest game start, only when its log names it and nothing else. */
  culprit(log: readonly string[]): string | null { return this.guilty(log)?.mod.info.name ?? null }

  /** Turns that mod off for its version of the game. */
  async turnOffCulprit(log: readonly string[], inCatalog: (gameDir: string, version: string, path: string) => Promise<unknown>): Promise<void> {
    const found = this.guilty(log)
    if (!found || found.gameDir !== this.gameDir()) throw new LauncherError('INVALID_INPUT', { details: 'no mod to turn off' })
    const { gameDir, version, mod } = found
    if (mod.inFolder) this.setOff(gameDir, version, this.off(gameDir, version).add(mod.hash))
    else await inCatalog(gameDir, version, mod.path)
  }

  private async has(sha512: string): Promise<boolean> {
    const bytes = await readFile(this.jar(sha512)).catch((e: unknown) => { if (!absent(e)) throw e; return null })
    return bytes !== null && createHash('sha512').update(bytes).digest('hex') === sha512
  }

  /**
   * Of the mods an own server works with: those the player has in another version while this one is still here or on
   * the server itself. Asks nobody.
   */
  async atHand(version: string, mods: readonly OwnServerMod[]): Promise<FriendMod[]> {
    if (!mods.length) return []
    const { own } = await this.own(version), found: FriendMod[] = []
    for (const { path, ...mod } of mods) {
      const copies = own.filter((one) => one.info.ids.includes(mod.id))
      if (!copies.length || copies.some((one) => one.info.version === mod.version)) continue
      if (path !== undefined && !(await this.has(mod.sha512))) await this.take(path, mod.sha512).catch(() => undefined)
      if (await this.has(mod.sha512)) found.push(mod)
    }
    return found
  }

  private async take(path: string, sha512: string): Promise<void> {
    const bytes = await readFile(path), temp = join(this.root, `${randomUUID()}.tmp`)
    // The server may have been changed since.
    if (createHash('sha512').update(bytes).digest('hex') !== sha512) return
    await mkdir(this.root, { recursive: true })
    try {
      await writeFile(temp, bytes)
      await rename(temp, this.jar(sha512))
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
  }

  async compare(version: string, mods: readonly FriendMod[]): Promise<{ add: FriendMod[]; replaced: string[]; unknown: FriendMod[] }> {
    const { own } = await this.own(version), out = this.out(own, version), { add, leave } = arrange(own, mods, [], out)
    // What does not start in this version anyway is not about this server.
    const anyway = arrange(own, [], [], out).leave
    const absentHere: FriendMod[] = []
    for (const mod of add) if (!(await this.has(mod.sha512))) absentHere.push(mod)
    const known = await this.source.byHash(absentHere.map((mod) => mod.sha512))
    return { add, replaced: leave.filter((one) => !anyway.includes(one)).map((one) => one.info.name), unknown: absentHere.filter((mod) => !known.has(mod.sha512)) }
  }

  async install(mods: readonly FriendMod[], onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<void> {
    const wanted: FriendMod[] = []
    for (const mod of mods) if (!(await this.has(mod.sha512))) wanted.push(mod)
    const known = await this.source.byHash(wanted.map((mod) => mod.sha512))
    const files = wanted.map((mod) => ({ mod, file: known.get(mod.sha512)?.file }))
    const total = files.reduce((sum, { file }) => sum + (file?.size ?? 0), 0)
    let done = 0
    for (const { mod, file } of files) {
      if (!file) throw unavailable()
      await this.fetch(file, mod.id, signal, (count) => onProgress(done += count, total))
    }
  }

  /** Downloads and checks one file. It must be the mod it is said to be, whoever has said it. */
  private async fetch(file: ModFile, id: string | null, signal?: AbortSignal, onBytes?: (count: number) => void): Promise<JarInfo> {
    await mkdir(this.root, { recursive: true })
    const { sha512 } = file.hashes, temp = join(this.root, `${randomUUID()}.tmp`)
    try {
      await this.source.download(file, temp, signal, onBytes)
      const info = readJar(await readFile(temp), 'server-mod')
      if (!info || info.server || (id !== null && !info.ids.includes(id))) throw unavailable()
      await rename(temp, this.jar(sha512))
      return info
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
  }

  /** Before a start of the game, `server` — of one that joins it; undefined — nothing is added to the player's mods and nothing is left out. */
  async prepare(version: string, server?: Partial<JoinMods> & Pick<JoinMods, 'mods'>, extra: readonly FriendMod[] = []): Promise<{ fabricId: string; modsFile: string; modsFolder?: string } | undefined> {
    const mods = server?.mods ?? []
    this.latest = null
    if (!mods.length && !extra.length && !Object.hasOwn(SKIN_PINS.profiles, version)) return undefined
    const { own, unclear } = await this.own(version), { add, leave } = arrange(own, mods, extra, this.out(own, version))
    const kept = own.filter((one) => !leave.includes(one))
    this.latest = { gameDir: this.gameDir(), version, mods: kept.map((one) => ({ path: one.path, info: one.info, own: one })) }
    if (!add.length && !leave.length) return undefined
    const fabric = fabricVersionJson(version, SKIN_PINS)
    if (!fabric) throw unavailable()
    let added: { path: string; info: JarInfo }[] = []
    for (const mod of add) {
      const path = this.jar(mod.sha512), info = await this.has(mod.sha512) ? readJar(await readFile(path), 'server-mod') : null
      if (!info) throw unavailable()
      added.push({ path, info })
    }
    // Without a file the player went on without, whatever needs it would not let the game start.
    for (let before = -1; before !== added.length;) {
      before = added.length
      const here = new Set([...kept, ...added].flatMap(({ info }) => [...info.ids, ...info.inside]))
      added = added.filter(({ info }) => info.needs.every((id) => BUILT_IN.has(id.toLowerCase()) || here.has(id.toLowerCase())))
    }
    this.latest.mods.push(...added)
    await mkdir(this.root, { recursive: true })
    // Fabric always reads the whole `mods/`. When something there has to wait, an empty folder takes its place and the rest is listed.
    const aside = leave.some((one) => one.inFolder), modsFolder = join(this.root, 'none')
    if (aside) {
      await rm(modsFolder, { recursive: true, force: true })
      await mkdir(modsFolder)
    }
    const listed = [...[...kept, ...unclear].filter((one) => aside || !one.inFolder), ...added].map((one) => one.path)
    const modsFile = await writeModsFile(this.gameDir(), join(this.root, 'join.txt'), listed)
    return { fabricId: fabric.id, modsFile, ...(aside ? { modsFolder } : {}) }
  }

  /**
   * Modrinth cannot be asked for the id of a mod. So the names that look like it are tried, and only a file that calls itself exactly so counts;
   * two such projects are no answer.
   */
  async find(id: string, version: string): Promise<FoundMod | null> {
    const wanted = letters(id)
    if (wanted.length < 3) return null
    const queries = [...new Set([id, id.replace(/[-_]+/g, ' '), id.slice(0, 8), id.slice(0, 5)])]
    const seen = new Map<string, { id: string; title: string }>()
    for (const query of queries) {
      const { items } = await this.source.search({ kind: 'mod', query, version, offset: 0 })
      for (const item of items) if (alike(wanted, letters(item.title)) || alike(letters(item.title), wanted)) seen.set(item.id, item)
    }
    const found: FoundMod[] = []
    for (const project of [...seen.values()].slice(0, 4)) {
      const latest = await this.source.latest(project.id, version), file = latest && jarFile(latest)
      if (!latest || !file || !compatibleMod(latest, version)) continue
      const there = await lstat(this.jar(file.hashes.sha512)).then(() => this.has(file.hashes.sha512), () => false)
      const info = there ? readJar(await readFile(this.jar(file.hashes.sha512)), 'server-mod') : await this.fetch(file, null).catch((e: unknown) => {
        if (e instanceof LauncherError && e.code === 'MOD_UNAVAILABLE') return null
        throw e
      })
      if (info?.ids.includes(id)) found.push({ id, project: project.id, title: project.title })
    }
    return found.length === 1 ? found[0]! : null
  }

  /** The found projects with everything they require. */
  async installFound(found: readonly FoundMod[], version: string, onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<FriendMod[]> {
    const set = new Map(), files: ModFile[] = []
    for (const { project } of found) files.push(...(await addToSet(this.source, 'mod', version, project, set)).values())
    const total = files.reduce((sum, file) => sum + file.size, 0), mods: FriendMod[] = []
    let done = 0
    for (const file of files) {
      const { sha512 } = file.hashes
      let info: JarInfo | null = null
      if (await this.has(sha512)) {
        info = readJar(await readFile(this.jar(sha512)), 'server-mod')
        onProgress(done += file.size, total)
      }
      info ??= await this.fetch(file, null, signal, (count) => onProgress(done += count, total))
      mods.push({ id: info.ids[0]!, name: info.name, version: info.version, sha512 })
    }
    return mods
  }
}
