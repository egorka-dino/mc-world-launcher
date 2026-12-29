import { LauncherError } from '@shared/errors'
import { pluginSlug } from '@shared/mods'
import type { PluginKind } from '@shared/plugins'
import type { UpdateWatch } from '@core/services/Addons'
import { BUILT_IN } from '../hosting/jarInfo'
import type { JarInfo } from '../hosting/jarInfo'
import { wrongGame } from '../hosting/gameVersions'
import { fits } from './joinMods'
import { pluginVersionId } from './modSet'
import type { Download, ModEntry, PluginSource } from './modSet'

/** How long a start waits for the catalog, for what a new version requires, and for the next bytes of a file. */
export interface UpdateLimits { catalogMs: number; needsMs: number; quietMs: number }
export const UPDATE_LIMITS: UpdateLimits = { catalogMs: 4000, needsMs: 8000, quietMs: 10_000 }

/** The result of `work`, or a failure when it takes too long or nobody needs it any more. What it still does by itself must not matter. */
export async function within<T>(ms: number, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  signal?.throwIfAborted()
  let end = (): void => undefined
  try {
    return await Promise.race([work(), new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new LauncherError('NETWORK_OFFLINE', { details: 'no answer in time' })), ms)
      const stop = () => reject(new LauncherError('CANCELLED'))
      signal?.addEventListener('abort', stop, { once: true })
      end = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop) }
    })])
  } finally {
    end()
  }
}

/**
 * The installed plugins of MC World whose first version in the catalog is another one: newer, or the one before it when the site has taken the
 * newest back. All are asked at once. No answer, no access and no fitting version mean that the installed one stays.
 */
export async function otherVersions(plugins: PluginSource | undefined, kind: PluginKind, gameVersion: string, installed: Iterable<ModEntry>, limits: UpdateLimits, watch: UpdateWatch): Promise<{ id: string; plugins: PluginSource }[]> {
  if (!plugins) return []
  const found = await Promise.all([...installed].map(async ({ id, versionId }) => {
    const slug = pluginSlug(id)
    if (slug === null) return []
    try {
      const answer = await within(limits.catalogMs, watch.signal, () => plugins.find(slug, kind, gameVersion))
      // The installation takes exactly what was found here.
      return pluginVersionId(answer.version) === versionId ? [] : [{ id, plugins: { find: async () => answer, download: plugins.download.bind(plugins) } }]
    } catch (e) {
      watch.failed(id, e)
      return []
    }
  }))
  return found.flat()
}

/** The signal and the counter for a download that must neither hang nor go on after a cancel; `part` — how much of the whole it is. */
export function transfer(downloads: readonly Download[], quietMs: number, watch: UpdateWatch): { signal: AbortSignal; onBytes(count: number): void; end(): void } {
  const quiet = new AbortController(), total = downloads.reduce((sum, { size }) => sum + size, 0)
  let done = 0, timer: ReturnType<typeof setTimeout> | undefined
  const heard = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), quietMs) }
  heard()
  return {
    signal: watch.signal ? AbortSignal.any([watch.signal, quiet.signal]) : quiet.signal,
    onBytes: (count) => { heard(); watch.progress(Math.min(1, (done += count) / Math.max(total, 1))) },
    end: () => clearTimeout(timer),
  }
}

/** What would not let these work together, as far as their JARs tell. */
function troubles(jars: readonly JarInfo[]): Set<string> {
  const found = new Set<string>()
  for (const jar of jars) {
    const [name] = jar.ids
    if (jars.some((other) => other !== jar && other.ids[0] === name)) found.add(`${name} twice`)
    for (const need of jar.needs) {
      const id = need.toLowerCase()
      if (BUILT_IN.has(id)) continue
      const there = jars.filter((other) => other.ids.includes(id))
      if (there.length ? !there.some((other) => fits(other.version, jar.ranges[id])) : !jars.some((other) => other.inside.includes(id))) found.add(`${name} needs ${id}`)
    }
  }
  return found
}

/** A set that works now with this Minecraft stays when the new one would have a trouble that was not there before. */
export function mustFit(before: readonly JarInfo[], after: readonly JarInfo[], game: string): void {
  // What is for another Minecraft does not work anyway, so it gets in nobody's way.
  const wrong = (jars: readonly JarInfo[]) => jars.filter((jar) => wrongGame(jar, game)), works = (jars: readonly JarInfo[]) => jars.filter((jar) => !wrongGame(jar, game))
  const known = new Set([...troubles(works(before)), ...wrong(before).map(({ ids }) => `${ids[0]} needs minecraft`)])
  const fresh = [...wrong(after).map(({ ids }) => `${ids[0]} needs minecraft`), ...troubles(works(after))].find((trouble) => !known.has(trouble))
  if (fresh) throw new LauncherError('MOD_DEPENDENCY', { params: { name: fresh.split(' ')[0]! }, details: fresh })
}
