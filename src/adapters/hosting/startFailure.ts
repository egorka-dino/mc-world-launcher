import type { AddonKind } from '@shared/mods'

/** How a log names whom to blame: ids of mods or files of plugins. */
export interface Blamed { ids: string[]; files: string[] }

/** Fabric Loader and Mixin write these lines about the mod that has just stopped the start. */
const FABRIC = [
  /Could not execute entrypoint stage '[^']+' due to errors, provided by '([^']+)'/,
  /^\s*(?:[-*]\s+)?Mod '[^']*' \(([\w-]+)\) \S+ (?:requires|is incompatible with|conflicts with|breaks) /,
  /Mixin apply for mod ([\w-]+) failed/,
  /from mod ([\w-]+) failed injection check/,
]
/** Two mods that do not get on: either may go, so both are named. */
const QUARREL = /^\s*(?:[-*]\s+)?Mod '[^']*' \(([\w-]+)\) \S+ (?:is incompatible with|conflicts with|breaks) /, OTHER = /\bmod '[^']*' \(([\w-]+)\)/

/** All the mods the log of the game names as the reason why it did not start; a warning is not a reason. */
export function gameBlames(log: readonly string[]): string[] {
  const ids = new Set<string>()
  for (const line of log) {
    if (line.startsWith('[WARN]')) continue
    const quarrel = QUARREL.exec(line), id = quarrel?.[1] ?? FABRIC.map((pattern) => pattern.exec(line)?.[1]).find(Boolean)
    if (id) ids.add(id.toLowerCase())
    // Without the other name it is not clear either.
    if (quarrel) ids.add(OTHER.exec(line.slice(quarrel[0].length))?.[1]?.toLowerCase() ?? '')
  }
  return [...ids]
}

/** Paper names the file of the plugin in every line of a stack trace that comes from it: `at x.jar//a.B.c(B.java:1) ~[?:?]`, earlier `~[x.jar:?]`. */
const FRAME = /^\s*at (?:([^/\\]+\.jar)\/\/.+|.+\) ~?\[([^\][/\\]+\.jar):[^\]]*\])$/
const FATAL = /(?:Encountered an unexpected exception|Failed to start the minecraft server|Exception in server tick loop|This crash report has been saved to)/

/**
 * Only what the log says itself. A plugin that Paper could not load is not enough: Paper goes on without it, so something else has stopped
 * the server. The names are still to be compared with what is on the server.
 */
export function blamed(kind: AddonKind, log: readonly string[]): Blamed {
  if (kind === 'server-mod') {
    for (const pattern of FABRIC) for (const line of log) {
      const id = pattern.exec(line)?.[1]
      if (id) return { ids: [id.toLowerCase()], files: [] }
    }
    return { ids: [], files: [] }
  }
  const start = log.findIndex((line) => FATAL.test(line))
  const files = new Set<string>()
  for (const line of start < 0 ? [] : log.slice(start + 1)) {
    const frame = FRAME.exec(line), file = frame?.[1] ?? frame?.[2]
    if (file && !/^(?:paper|server|minecraft|spigot|craftbukkit)[-.\w]*\.jar$/i.test(file)) files.add(file)
    // The next message of the log: the trace of the fatal error is over.
    else if (/^\[[\d:]+ \w+\]/.test(line)) break
  }
  // Libraries are in the trace too; the caller knows which of the files are plugins.
  return { ids: [], files: [...files] }
}
