import { existsSync, readFileSync, renameSync } from 'node:fs'

/**
 * If `file` exists but is not valid JSON, move it to `<dir>/<name>.corrupt-<ts>.json` and return the new path.
 * User data is never silently discarded (PLAN S03): the broken file is kept next to the fresh config.
 */
export function quarantineIfCorrupt(file: string, now: () => number = Date.now): string | undefined {
  if (!existsSync(file)) return undefined
  try {
    JSON.parse(readFileSync(file, 'utf8'))
    return undefined
  } catch {
    const base = file.replace(/\.json$/i, '')
    const target = `${base}.corrupt-${now()}.json`
    renameSync(file, target)
    return target
  }
}
