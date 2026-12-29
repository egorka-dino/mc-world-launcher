import { readFile } from 'node:fs/promises'
import { LauncherError } from '@shared/errors'
import { pluginSlug } from '@shared/mods'
import type { AddonKind, SourceKind } from '@shared/mods'
import type { Transfer } from '@core/ports'
import type { UpdateWatch } from '@core/services/Addons'
import { laterOf, wrongGame } from '../hosting/gameVersions'
import { readJar } from '../hosting/jarInfo'
import type { JarInfo } from '../hosting/jarInfo'
import { MAX_MODS, conflict, fromModrinth, unavailable } from './modSet'
import type { Download, Loose, ModEntry } from './modSet'
import { jarFile, listsOtherLoaders } from './modrinth'
import { NOT_THERE } from './modrinth'
import type { ModDependency, ModVersion, Modrinth } from './modrinth'
import { freshTroubles, within } from './pluginUpdate'
import type { UpdateLimits } from './pluginUpdate'
import { fits } from './joinMods'

/** A later release of what is installed. */
export interface Newer { current: ModEntry; version: ModVersion }
/** It together with the projects it has begun to require. */
export interface Unit { current: ModEntry; next: Download; needs: Download[] }

/** Only what came from Modrinth and what the player does not keep. */
export const mayUpdate = (entry: ModEntry): boolean => pluginSlug(entry.id) === null && !entry.pinned

/** Two questions for the whole set. `rejected` — the versions the player has gone back from. */
export async function newerVersions(source: Modrinth, kind: SourceKind, gameVersion: string, installed: Iterable<ModEntry>, rejected: ReadonlySet<string> = new Set()): Promise<Newer[]> {
  const entries = [...installed].filter(mayUpdate), hashes = entries.map(({ hash }) => hash)
  if (!entries.length) return []
  const [newest, published] = await Promise.all([source.newest(hashes, gameVersion, kind), source.published(hashes)])
  return entries.flatMap((current) => {
    const since = published.get(current.hash)
    const version = newest.get(current.hash)?.find((one) => one.project_id === current.id && one.id !== current.versionId && one.version_number !== current.version &&
      !rejected.has(one.id) && (since === undefined || Date.parse(one.date_published) > since))
    return version ? [{ current, version }] : []
  })
}

/** Something to put in, before anybody has looked at what it requires. */
export interface Wanted {
  current: ModEntry
  next: Download
  /** What the player has worked with until now, so its requirements are not new. */
  before?: ModEntry
  /** The file is for other loaders too and lists the needs of them all. */
  others: boolean
}

const withNeeds = (source: Modrinth, kind: SourceKind, gameVersion: string, found: readonly Newer[], installed: ReadonlyMap<string, ModEntry>, failed: UpdateWatch['failed']): Promise<Unit[]> =>
  unitsOf(source, kind, gameVersion, found.map(({ current, version }) => ({
    current, before: current, others: listsOtherLoaders(version, kind), next: fromModrinth(source, { ...current, ...facts(version) }, jarFile(version)!),
  })), installed, failed)

/** Finds what the new versions have begun to require. One that cannot have it stays as it is. */
export async function unitsOf(source: Modrinth, kind: SourceKind, gameVersion: string, wanted: readonly Wanted[], installed: ReadonlyMap<string, ModEntry>, failed: UpdateWatch['failed']): Promise<Unit[]> {
  const known = new Map<string, Promise<Download | null>>(), units: Unit[] = []
  const project = async (dep: ModDependency): Promise<string> => {
    const id = dep.project_id ?? [...installed.values()].find(({ versionId }) => versionId === dep.version_id)?.id
    if (id) return id
    if (!dep.version_id) throw unavailable()
    return (await source.version(dep.version_id)).project_id
  }
  const load = async (id: string, named: string | null | undefined): Promise<Download | null> => {
    const exact = named ? await source.version(named).catch(() => undefined) : undefined
    const version = exact?.version_type === 'release' && exact.project_id === id && exact.game_versions.includes(gameVersion) && jarFile(exact) ? exact : await source.latest(id, gameVersion, kind, true)
    const file = version && jarFile(version)
    return version && file ? fromModrinth(source, { ...await source.project(id, kind), ...facts(version), enabled: true }, file) : null
  }
  /** The dependencies as they are kept, and what has to come with them. */
  const follow = async (others: boolean, dependencies: ModDependency[], before: ModEntry | undefined, seen: Map<string, Download>): Promise<ModDependency[]> => {
    const kept: ModDependency[] = []
    for (const dep of dependencies) {
      if (dep.dependency_type !== 'required') { kept.push(dep); continue }
      const id = await project(dep), full = { ...dep, project_id: id }
      // What the installed version could do without is not new either: the player has it in another way.
      if (installed.has(id) || seen.has(id) || before?.dependencies.some((old) => old.dependency_type === 'required' && old.project_id === id)) { kept.push(full); continue }
      if (seen.size + installed.size >= MAX_MODS || seen.size >= 32) throw unavailable()
      if (!known.has(id)) known.set(id, load(id, dep.version_id))
      const need = await known.get(id)!
      if (!need) {
        if (others) continue
        throw unavailable()
      }
      seen.set(id, need)
      need.entry.dependencies = await follow(others, need.entry.dependencies, undefined, seen)
      kept.push(full)
    }
    return kept
  }
  for (const { current, next, before, others } of wanted) {
    try {
      const seen = new Map<string, Download>()
      next.entry.dependencies = await follow(others, next.entry.dependencies, before, seen)
      units.push({ current, next, needs: [...seen.values()] })
    } catch (e) {
      // Without the network there is nothing to go on with; what is no longer on Modrinth is about this one alone.
      if (!(e instanceof LauncherError && (e.code === 'MOD_UNAVAILABLE' || e.details === NOT_THERE))) throw e
      failed(current.id, e)
    }
  }
  return units
}
export const facts = (version: ModVersion): Pick<ModEntry, 'version' | 'versionId' | 'hash' | 'dependencies'> =>
  ({ version: version.version_number, versionId: version.id, hash: jarFile(version)!.hashes.sha512, dependencies: version.dependencies })

/** What there is to change, asked within the time a start has for it. */
export async function findUnits(source: Modrinth, kind: SourceKind, gameVersion: string, installed: ReadonlyMap<string, ModEntry>, limits: UpdateLimits, watch: UpdateWatch, rejected?: ReadonlySet<string>): Promise<Unit[]> {
  const found = await within(limits.catalogMs, watch.signal, () => newerVersions(source, kind, gameVersion, installed.values(), rejected))
  return found.length ? within(limits.needsMs, watch.signal, () => withNeeds(source, kind, gameVersion, found, installed, watch.failed)) : []
}

/** Every file once: two new versions may require the same project. */
export const filesOf = (units: readonly Unit[]): Download[] => [...new Set(units.flatMap(({ next, needs }) => [next, ...needs]))]

/** A set of JARs that may be replaced: `now` — null when nobody can read it. */
export interface Choice { now: JarInfo | null; next: JarInfo; needs: JarInfo[] }

/** The version inside the file has the last word. The same one is no step back: some authors forget to change it. */
function notEarlier(next: JarInfo, now: JarInfo | null): boolean {
  const order = now && laterOf(next.version, now.version)
  return order === null || order >= 0
}

/** Of what the new versions have begun to require: only what nothing here gives already, such as the player's own file. */
function lacking<T extends Choice>(jars: readonly JarInfo[], taken: Iterable<T>, game: string): JarInfo[] {
  const lack = new Set<JarInfo>(), works = jars.filter((jar) => !wrongGame(jar, game))
  for (const { needs } of taken) for (const need of needs) if (![...works, ...lack].some((jar) => jar.ids.some((id) => need.ids.includes(id)))) lack.add(need)
  return [...lack]
}

const MAX_STEPS = 3000
/**
 * As many of the new versions as work together with each other and with `fixed`; the rest stays as it is. A trouble that was there before does
 * not count. Tries the whole set first, then without each of those the first trouble is about, and so on.
 */
export function choose<T extends Choice>(fixed: readonly JarInfo[], choices: readonly T[], game: string): { taken: T[]; jars: JarInfo[]; needs: JarInfo[] } {
  const before = [...fixed, ...choices.flatMap(({ now }) => now ?? [])]
  const without = (left: ReadonlySet<T>) => {
    const taken = choices.filter((one) => !left.has(one)), jars = [...fixed, ...choices.flatMap((one) => (left.has(one) ? one.now ?? [] : one.next))]
    const needs = lacking(jars, taken, game)
    return { taken, jars: [...jars, ...needs], needs }
  }
  const about = (left: ReadonlySet<T>): T[] | null => {
    const [trouble] = freshTroubles(before, without(left).jars, game)
    if (!trouble) return null
    const names = [trouble.of, trouble.with], open = choices.filter((one) => !left.has(one))
    const named = open.filter(({ now, next, needs }) => [now, next, ...needs].some((jar) => jar && names.some((name) => jar.ids.includes(name) || jar.inside.includes(name))))
    return named.length ? named : open
  }
  const seen = new Set<string>(), key = (left: ReadonlySet<T>) => choices.map((one) => (left.has(one) ? '-' : '+')).join('')
  let level: ReadonlySet<T>[] = [new Set<T>()]
  for (let steps = 0; level.length && steps < MAX_STEPS;) {
    const deeper: ReadonlySet<T>[] = []
    for (const left of level) {
      if (++steps > MAX_STEPS) break
      const involved = about(left)
      if (!involved) return without(left)
      for (const one of involved) {
        const less = new Set([...left, one]), id = key(less)
        if (!seen.has(id)) { seen.add(id); deeper.push(less) }
      }
    }
    level = deeper
  }
  // Too many ways: everything that has a trouble stays.
  let left: ReadonlySet<T> = new Set<T>()
  for (let involved = about(left); involved?.length; involved = about(left)) left = new Set([...left, ...involved])
  return without(left)
}

export interface Fitting {
  /** Whether a file is for this place at all. */
  suits?(info: JarInfo): boolean
  /** Where to put a file until it is known to fit. */
  path(download: Download): string
  /** What is installed now; null — it is gone or says nothing. */
  now(entry: ModEntry): Promise<JarInfo | null>
  /** What works and stays as it is: the rest of the set, the owner's own files. */
  fixed: readonly JarInfo[]
  /** The same of what is turned off. */
  off: readonly JarInfo[]
  load: Transfer
  /** What is turned off comes too, whatever it gets on with: nothing loads it, and turning it on checks it again. */
  parked?: boolean
}

/** Downloads everything and picks what fits. A file that cannot be got is a failure of the whole: half of a set is not a set. */
export async function tryOn(units: readonly Unit[], kind: AddonKind, game: string, { path, now, fixed, off, load, parked = false, suits = () => true }: Fitting): Promise<{ taken: Unit[]; files: Download[] }> {
  const read = new Map<Download, JarInfo | null>()
  for (const file of filesOf(units)) {
    // The hash of a file of MC World is known only now.
    file.entry.hash = await file.fetch(path(file), load)
    const info = readJar(await readFile(path(file)), kind)
    read.set(file, info && suits(info) ? info : null)
  }
  const choices: (Choice & { unit: Unit })[] = []
  for (const unit of units) {
    const next = read.get(unit.next), needs = unit.needs.map((need) => read.get(need)), was = await now(unit.current)
    // Nobody can answer for a file that says nothing about itself.
    if (next && needs.every((need) => need !== null && need !== undefined) && notEarlier(next, was)) choices.push({ unit, now: was, next, needs: needs as JarInfo[] })
  }
  const stays = (of: boolean) => units.filter((unit) => unit.current.enabled === of && !choices.some((one) => one.unit === unit)).map(({ current }) => now(current))
  const rest = async (of: boolean) => (await Promise.all(stays(of))).filter((jar) => jar !== null)
  const works = choose([...fixed, ...await rest(true)], choices.filter(({ unit }) => unit.current.enabled), game)
  // What is turned off changes when all of it could be turned on again. It is no reason to bring anything new.
  const idle = parked ? { taken: choices.filter(({ unit, next }) => !unit.current.enabled && !wrongGame(next, game)) } : choose([...works.jars, ...off, ...await rest(false)], choices.filter(({ unit, needs }) => !unit.current.enabled && !needs.length), game)
  const taken = [...works.taken, ...idle.taken].map(({ unit }) => unit)
  return { taken, files: [...taken.map(({ next }) => next), ...[...read].filter(([, info]) => info && works.needs.includes(info)).map(([file]) => file)] }
}

/** Whether the JARs agree where Modrinth names another version. */
export function mustAgree(loose: readonly Loose[], jar: (entry: ModEntry) => JarInfo | null | undefined): void {
  for (const { needer, needed } of loose) {
    const [one, other] = [jar(needer), jar(needed)]
    if (!one || !other || other.ids.some((id) => !fits(other.version, one.ranges[id]))) throw conflict(needed.title)
  }
}

/** The name of what does not get on with the rest though all of it is here. Something that is missing is not looked for. */
export function clash(before: readonly JarInfo[], after: readonly JarInfo[], game: string): JarInfo | undefined {
  for (const { of, with: other } of freshTroubles(before, after, game)) {
    const found = of !== other && after.find((jar) => jar.ids.includes(other))
    if (found) return found
  }
  return undefined
}

/** Old lists name some dependencies only by their version, and that changes now. */
export function nameProjects(mods: Map<string, ModEntry>): void {
  const known = new Map([...mods.values()].map(({ id, versionId }) => [versionId, id]))
  for (const [id, entry] of mods) if (entry.dependencies.some((dep) => !dep.project_id && dep.version_id && known.has(dep.version_id))) {
    mods.set(id, { ...entry, dependencies: entry.dependencies.map((dep) => (dep.project_id || !dep.version_id ? dep : { ...dep, project_id: known.get(dep.version_id) })) })
  }
}
