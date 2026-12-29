import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import semver from 'semver'
import { LauncherError } from '@shared/errors'
import type { FriendMod, JoinMods } from '@shared/friendMods'
import type { FoundMod, JoinModsPort } from '@core/services/JoinMods'
import { fabricVersionJson } from '@core/skins'
import { SKIN_PINS } from '@shared/skins'
import { BUILT_IN, readJar } from '../hosting/jarInfo'
import type { JarInfo } from '../hosting/jarInfo'
import { writeModsFile } from './modCatalog'
import type { ModCatalog } from './modCatalog'
import { compatibleMod, jarFile } from './modrinth'
import type { ModFile, Modrinth } from './modrinth'
import { addToSet, missing as absent, unavailable } from './modSet'

/** A mod the player already has: from the catalog, or in `mods/` of the game folder. */
export interface OwnMod { path: string; info: JarInfo; inFolder: boolean }
export interface Arrangement {
  /** What the player does not have in this version. */
  add: FriendMod[]
  /** The player's own mods this game starts without. */
  leave: OwnMod[]
}

/** `1.2` and `1.2.3+build` as semver sees them; null — something Fabric understands and semver does not. */
function plain(version: string): string | null {
  const m = /^(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]*))?(?:\+.*)?$/.exec(version)
  return m && `${m[1]}.${m[2] ?? 0}.${m[3] ?? 0}${m[4] === undefined ? '' : `-${m[4] || '0'}`}`
}

/** Whether Fabric would take `version` where one of `ranges` is asked for. Yes when it is not clear: the game itself tells it better. */
export function fits(version: string, ranges: readonly string[] | undefined): boolean {
  const own = plain(version)
  if (!own || !semver.valid(own) || !ranges?.length) return true
  return ranges.some((range) => range.trim().split(/\s+/).every((part) => {
    const m = /^(>=|<=|>|<|=|~|\^)?(.+)$/.exec(part), wanted = m && plain(m[2]!)
    if (!wanted) return true
    const rule = (m[1] ?? '') + wanted
    return !semver.validRange(rule) || semver.satisfies(own, rule, { includePrerelease: true })
  }))
}

/**
 * How the player's mods and the mods of a server get on in one game. The version of the server wins there: the player's copy of the same mod
 * steps aside, and so do the player's other mods that cannot work with that version. `extra` only fills gaps.
 */
export function arrange(own: readonly OwnMod[], wanted: readonly FriendMod[], extra: readonly FriendMod[] = []): Arrangement {
  const add: FriendMod[] = [], leave = new Set<OwnMod>(), changed = new Map<string, string>(), ids = new Set(wanted.map((mod) => mod.id))
  for (const mod of wanted) {
    const copies = own.filter((one) => one.info.ids.includes(mod.id)), same = copies.filter((one) => one.info.version === mod.version)
    for (const copy of copies) if (!same.includes(copy)) leave.add(copy)
    if (copies.length > same.length) changed.set(mod.id, mod.version)
    if (!same.length) add.push(mod)
  }
  for (const mod of extra) if (!ids.has(mod.id) && !own.some((one) => one.info.ids.includes(mod.id))) add.push(mod)
  // One that goes may take the next one with it.
  for (let before = -1; before !== leave.size;) {
    before = leave.size
    const gone = new Set([...leave].flatMap((one) => one.info.ids))
    const here = new Set([...ids, ...own.filter((one) => !leave.has(one)).flatMap((one) => [...one.info.ids, ...one.info.inside])])
    for (const one of own) {
      if (leave.has(one) || one.info.ids.some((id) => ids.has(id))) continue
      if (Object.entries(one.info.ranges).some(([id, ranges]) => (changed.has(id) ? !fits(changed.get(id)!, ranges) : gone.has(id) && !here.has(id)))) leave.add(one)
    }
  }
  return { add, leave: [...leave] }
}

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
  constructor(private readonly root: string, private readonly catalog: Pick<ModCatalog, 'enabledFiles'>, private readonly source: Modrinth, private readonly gameDir: () => string) {}

  private jar(sha512: string): string { return join(this.root, `${sha512}.jar`) }

  private async own(version: string): Promise<OwnMod[]> {
    const gameDir = this.gameDir(), folder = join(gameDir, 'mods')
    const names = await readdir(folder).catch((e: unknown) => { if (!absent(e)) throw e; return [] as string[] })
    const paths = [
      ...(await this.catalog.enabledFiles(gameDir, version)).map((path) => ({ path, inFolder: false })),
      // As Fabric itself looks there.
      ...names.filter((name) => name.endsWith('.jar') && !name.startsWith('.')).sort().map((name) => ({ path: join(folder, name), inFolder: true })),
    ]
    const own: OwnMod[] = []
    for (const one of paths) {
      const info = await readFile(one.path).then((bytes) => readJar(bytes, 'server-mod'), () => null)
      if (info) own.push({ ...one, info })
    }
    return own
  }

  private async has(sha512: string): Promise<boolean> {
    const bytes = await readFile(this.jar(sha512)).catch((e: unknown) => { if (!absent(e)) throw e; return null })
    return bytes !== null && createHash('sha512').update(bytes).digest('hex') === sha512
  }

  /** Of the mods an own server works with: those the player has in another version while this one is still here. Asks nobody. */
  async atHand(version: string, mods: readonly FriendMod[]): Promise<FriendMod[]> {
    if (!mods.length) return []
    const own = await this.own(version), found: FriendMod[] = []
    for (const mod of mods) {
      const copies = own.filter((one) => one.info.ids.includes(mod.id))
      if (copies.length && !copies.some((one) => one.info.version === mod.version) && await this.has(mod.sha512)) found.push(mod)
    }
    return found
  }

  async compare(version: string, mods: readonly FriendMod[]): Promise<{ add: FriendMod[]; replaced: string[]; unknown: FriendMod[] }> {
    const { add, leave } = arrange(await this.own(version), mods)
    const absentHere: FriendMod[] = []
    for (const mod of add) if (!(await this.has(mod.sha512))) absentHere.push(mod)
    const known = await this.source.byHash(absentHere.map((mod) => mod.sha512))
    return { add, replaced: leave.map((one) => one.info.name), unknown: absentHere.filter((mod) => !known.has(mod.sha512)) }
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

  /** Before the start of a game that joins a server; undefined — the player's own mods are all it needs. */
  async prepare(version: string, { mods }: JoinMods, extra: readonly FriendMod[]): Promise<{ fabricId: string; modsFile: string; modsFolder?: string } | undefined> {
    if (!mods.length && !extra.length) return undefined
    const own = await this.own(version), { add, leave } = arrange(own, mods, extra)
    if (!add.length && !leave.length) return undefined
    const kept = own.filter((one) => !leave.includes(one))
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
    await mkdir(this.root, { recursive: true })
    // Fabric always reads the whole `mods/`. When something there has to wait, an empty folder takes its place and the rest is listed.
    const aside = leave.some((one) => one.inFolder), modsFolder = join(this.root, 'none')
    if (aside) {
      await rm(modsFolder, { recursive: true, force: true })
      await mkdir(modsFolder)
    }
    const listed = [...kept.filter((one) => aside || !one.inFolder), ...added].map((one) => one.path)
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
