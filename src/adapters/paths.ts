import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, resolve, sep, basename } from 'node:path'
import { LauncherError } from '@shared/errors'

/** All launcher directories derive from Electron's userData dir (ARCHITECTURE §7). */
export interface LauncherPaths {
  userData: string
  configFile: string
  logsDir: string
  launcherLog: string
  cacheDir: string
  manifestCache: string
  runtimesDir: string
  defaultGameDir: string
}

export function resolvePaths(userDataDir: string): LauncherPaths {
  const userData = resolve(userDataDir)
  const logsDir = join(userData, 'logs')
  const cacheDir = join(userData, 'cache')
  return {
    userData,
    configFile: join(userData, 'config.json'),
    logsDir,
    launcherLog: join(logsDir, 'launcher.log'),
    cacheDir,
    manifestCache: join(cacheDir, 'version_manifest_v2.json'),
    runtimesDir: join(userData, 'runtimes'),
    defaultGameDir: join(userData, 'game'),
  }
}

/** Other launchers' directories the game dir must never be (or live inside), spec §8. */
export function forbiddenGameDirs(home: string, appData?: string): string[] {
  const dirs = [
    join(home, 'Library', 'Application Support', 'minecraft'),
    join(home, 'Library', 'Application Support', 'tlauncher'),
    join(home, '.minecraft'),
    join(home, '.tlauncher'),
  ]
  if (appData) dirs.push(join(appData, '.minecraft'), join(appData, '.tlauncher'))
  return dirs
}

/** realpath of the deepest existing ancestor plus the not-yet-existing remainder. */
function realish(p: string): string {
  const abs = resolve(p)
  const tail: string[] = []
  let cur = abs
  while (!existsSync(cur)) {
    const parent = dirname(cur)
    if (parent === cur) return abs
    tail.unshift(basename(cur))
    cur = parent
  }
  try {
    return join(realpathSync(cur), ...tail)
  } catch {
    return abs
  }
}

const norm = (p: string): string => p.toLowerCase()
const inside = (candidate: string, root: string): boolean => norm(candidate) === norm(root) || norm(candidate).startsWith(norm(root) + sep)

/**
 * Throws GAME_DIR_FORBIDDEN when `dir` is, or is inside, the official launcher's or TLauncher's directory
 * (case-insensitive; symlinks are resolved when the path exists). Returns the normalized directory.
 */
export function assertAllowedGameDir(dir: string, home: string, appData?: string): string {
  const candidates = [resolve(dir), realish(dir)]
  for (const root of forbiddenGameDirs(home, appData)) {
    const roots = [resolve(root), realish(root)]
    if (candidates.some((c) => roots.some((r) => inside(c, r)))) {
      throw new LauncherError('GAME_DIR_FORBIDDEN', { details: `${dir} is inside ${root}` })
    }
  }
  return resolve(dir)
}
