import { z } from 'zod'
import { LauncherError } from '@shared/errors'
import { modIdSchema, pluginSlug, projectIdSchema } from '@shared/mods'
import { versionIdSchema } from '@shared/versions'
import { NOT_ASKED } from '@core/services/PluginService'
import { laterOf } from '../hosting/gameVersions'
import { installedSchema, fromModrinth, fromPlugins } from './modSet'
import type { ModEntry, PluginSource } from './modSet'
import { NOT_THERE, jarFile } from './modrinth'
import type { ModVersion, Modrinth } from './modrinth'
import { facts, unitsOf } from './modrinthUpdate'
import type { Unit, Wanted } from './modrinthUpdate'
import { within } from './pluginUpdate'
import type { UpdateLimits } from './pluginUpdate'

/** What the launcher remembers about moving mods to one version of the game: `move.json` beside its list. */
export const moveSchema = z.object({
  /** The player does not want to hear about it. */
  hidden: z.boolean().catch(false),
  /** Where the latest move was from. */
  from: versionIdSchema.optional().catch(undefined),
  /** What has already been moved here. When the player removes one of them, it does not come back by itself. */
  moved: z.array(projectIdSchema).catch([]),
  /** The mods that had no release for this version. */
  waiting: z.array(installedSchema).catch([]),
  /** The versions that were tried and did not get on with the rest. */
  tried: z.array(modIdSchema).catch([]),
})
export type MoveState = z.infer<typeof moveSchema>
export const NOTHING_MOVED: MoveState = { hidden: false, moved: [], waiting: [], tried: [] }

/** The latest answer about what can be moved: `ready.json`. */
export const readySchema = z.object({
  next: z.number(),
  /** What was asked about. */
  key: z.string(),
  ready: z.array(z.object({ id: projectIdSchema, versionId: modIdSchema })),
})
export type Ready = z.infer<typeof readySchema>

/** The versions to take mods from, the best first: the nearest earlier one, then the nearest later one. */
export function nearest(versions: readonly string[], game: string): string[] {
  const order = (a: string, b: string) => laterOf(a, b) ?? 0, earlier = versions.filter((one) => order(one, game) < 0)
  return [...earlier.sort((a, b) => order(b, a)), ...versions.filter((one) => !earlier.includes(one)).sort(order)]
}

/** Of the mods of another version: what is not here. What was moved and then removed stays away, unless the player begins anew. */
export const leftOf = (source: ReadonlyMap<string, ModEntry>, target: ReadonlyMap<string, ModEntry>, { moved }: MoveState): ModEntry[] =>
  [...source.values()].filter(({ id }) => !target.has(id) && !(target.size && moved.includes(id)))

export interface Moves {
  /** What has a release for this version, together with everything it requires. */
  units: Unit[]
  /** Nobody has answered about these. */
  unknown: ReadonlySet<string>
}

/** Looks for releases of `wanted` for this version. One question for everything from Modrinth, and one for each plugin of MC World. */
export async function findMoves({ modrinth, plugins }: { modrinth: Modrinth; plugins?: PluginSource | undefined }, game: string, target: ReadonlyMap<string, ModEntry>, moving: readonly ModEntry[], limits: UpdateLimits, signal?: AbortSignal): Promise<Moves> {
  const unknown = new Set<string>()
  const ofModrinth = async (entries: readonly ModEntry[]): Promise<Wanted[]> => {
    const found = new Map([...await modrinth.newest(entries.map(({ hash }) => hash), game, 'mod')].map(([hash, [version]]) => [hash, version]))
    // A file its author has taken back cannot be asked about, but its project can.
    const silent = entries.filter(({ hash }) => !found.has(hash)), known = await modrinth.published(silent.map(({ hash }) => hash))
    await Promise.all(silent.filter(({ hash }) => !known.has(hash)).map(async ({ id, hash }) => found.set(hash, await modrinth.latest(id, game, 'mod', true).catch((e: unknown) => {
      if (e instanceof LauncherError && e.details === NOT_THERE) return undefined
      throw e
    }))))
    return entries.flatMap((current) => {
      const version: ModVersion | undefined = found.get(current.hash)
      return version?.project_id === current.id ? [{ current, others: false, next: fromModrinth(modrinth, { ...unpinned(current), ...facts(version) }, jarFile(version)!) }] : []
    })
  }
  const ofPlugins = async (current: ModEntry): Promise<Wanted[]> => {
    try {
      if (!plugins) throw new LauncherError('MOD_UNAVAILABLE', { details: NOT_ASKED })
      const answer = await within(limits.catalogMs, signal, () => plugins.find(pluginSlug(current.id)!, 'mod', game))
      const needs = await within(limits.needsMs, signal, () => Promise.all(answer.version.dependencies.map(({ project }) => modrinth.resolve(project))))
      return [{ current, others: false, next: fromPlugins(plugins, 'mod', answer, needs, current.enabled) }]
    } catch (e) {
      signal?.throwIfAborted()
      if (!(e instanceof LauncherError && ((e.code === 'MOD_UNAVAILABLE' && e.details !== NOT_ASKED) || e.details === NOT_THERE))) unknown.add(current.id)
      return []
    }
  }
  const own = moving.filter(({ id }) => pluginSlug(id) === null), wanted = (await Promise.all([
    within(limits.catalogMs, signal, () => ofModrinth(own)), ...moving.filter((one) => !own.includes(one)).map(ofPlugins),
  ])).flat()
  const together = new Map([...target, ...wanted.map(({ next }) => [next.entry.id, next.entry] as const)])
  let units = await within(limits.needsMs, signal, () => unitsOf(modrinth, 'mod', game, wanted, together, () => undefined))
  // One that cannot come may be what another one requires.
  for (let before = -1; before !== units.length;) {
    before = units.length
    const there = new Set([...target.keys(), ...units.flatMap(({ next, needs }) => [next, ...needs].map(({ entry }) => entry.id))])
    units = units.filter(({ next, needs }) => [next, ...needs].every(({ entry }) => entry.dependencies.every((dep) => dep.dependency_type !== 'required' || there.has(dep.project_id!))))
  }
  // Nothing is brought for what is turned off: turning it on brings it.
  return { units: units.map((unit) => (unit.current.enabled ? unit : { ...unit, needs: [] })), unknown }
}

/** The version a player keeps is a version of the file, and that is another one here. */
function unpinned(entry: ModEntry): ModEntry {
  const free = { ...entry }
  delete free.pinned
  return free
}
