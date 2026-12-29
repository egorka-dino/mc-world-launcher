import { LauncherError } from '@shared/errors'
import { pluginSlug } from '@shared/mods'
import type { PluginKind } from '@shared/plugins'
import type { UpdateWatch } from '@core/services/Addons'
import { BUILT_IN } from '../hosting/jarInfo'
import type { JarInfo } from '../hosting/jarInfo'
import { suits, tooNew, wrongGame } from '../hosting/gameVersions'
import { fits } from './joinMods'
import { SKIN_PINS } from '@shared/skins'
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

/** `of` cannot work: it needs `with`, does not get on with it, or is there twice. */
export interface Trouble { of: string; with: string; text: string }

/** What would not let these work together, as far as their JARs tell. */
function troubles(jars: readonly JarInfo[]): Trouble[] {
  const found: Trouble[] = [], add = (of: string, how: string, other: string) => found.push({ of, with: other, text: `${of} ${how} ${other}` })
  for (const jar of jars) {
    const name = jar.ids[0]!
    if (jars.some((other) => other !== jar && other.ids[0] === name)) add(name, 'is there twice as', name)
    for (const need of jar.needs) {
      const id = need.toLowerCase()
      if (BUILT_IN.has(id)) continue
      const there = jars.flatMap((other) => [...(other.ids.includes(id) ? [other.version] : []), ...(Object.hasOwn(other.carried, id) ? other.carried[id]! : [])])
      if (!there.some((version) => fits(version, jar.ranges[id]))) add(name, 'needs', id)
    }
    // The same Fabric for the game and for servers.
    if (!fits(SKIN_PINS.fabricLoader, jar.ranges['fabricloader'])) add(name, 'needs', 'fabricloader')
    for (const [id, versions] of Object.entries(jar.breaks)) {
      if (!BUILT_IN.has(id) && jars.some((other) => other !== jar && other.ids.includes(id) && suits(other.version, versions) === true)) add(name, 'breaks', id)
    }
  }
  return found
}

/** The troubles of `after` that `before` does not have. */
export function freshTroubles(before: readonly JarInfo[], after: readonly JarInfo[], game: string): Trouble[] {
  // What is for another Minecraft does not work anyway, so it gets in nobody's way.
  const other = (jar: JarInfo) => wrongGame(jar, game) || tooNew(jar, game)
  const all = (jars: readonly JarInfo[]): Trouble[] => [
    ...jars.filter(other).map(({ ids }) => ({ of: ids[0]!, with: 'minecraft', text: `${ids[0]} needs minecraft` })), ...troubles(jars.filter((jar) => !other(jar))),
  ]
  const known = new Set(all(before).map(({ text }) => text))
  return all(after).filter(({ text }) => !known.has(text))
}

/** A set that works now with this Minecraft stays when the new one would have a trouble that was not there before. */
export function mustFit(before: readonly JarInfo[], after: readonly JarInfo[], game: string): void {
  const [fresh] = freshTroubles(before, after, game)
  if (fresh) throw new LauncherError('MOD_DEPENDENCY', { params: { name: fresh.of }, details: fresh.text })
}
