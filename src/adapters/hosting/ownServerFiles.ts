import { lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { OwnServerFiles } from '@core/services/OwnServerActions'
import { LauncherError } from '@shared/errors'
import { MARK, MODEL, checkMobFiles } from './mobFiles'
import { hashFile } from './serverJars'
import { readStoredZip } from './storedZip'
import type { ZipEntry } from './storedZip'

const PACKS = ['plugins', 'BetterMob', 'packs'], MODELS = ['plugins', 'BetterModel', 'models']
const bad = (why: string): LauncherError => new LauncherError('CHECKSUM_MISMATCH', { details: `the file from MC World is not accepted: ${why}` })

/** Windows does not let a file go while a program has it open: the server keeps its data packs open until it reads them again. */
export const isHeld = (e: unknown): boolean => ['EPERM', 'EACCES', 'EBUSY'].includes((e as { code?: string }).code ?? '')

/** Tries again while the file is held, up to `ms`. */
export async function patiently(ms: number, work: () => Promise<void>): Promise<void> {
  for (const until = Date.now() + ms; ;) {
    try {
      return await work()
    } catch (e) {
      if (!isHeld(e) || Date.now() >= until) throw e
      await new Promise((r) => setTimeout(r, 100))
    }
  }
}

/** Java shares writing but not deleting, so a held file gets its new content in the same place. */
async function rewrite(place: string, content: Buffer): Promise<void> {
  const file = await open(place, 'r+')
  try {
    await file.write(content, 0, content.length, 0)
    await file.truncate(content.length)
    await file.sync()
  } finally {
    await file.close()
  }
}

/** A folder that a link could lead out of the server is not written to. */
export async function realFolder(root: string, parts: string[]): Promise<string> {
  let at = root
  for (const part of parts) {
    at = join(at, part)
    await mkdir(at).catch((e: unknown) => { if ((e as { code?: string }).code !== 'EEXIST') throw e })
    if (!(await lstat(at)).isDirectory()) throw bad('a folder of the server is a link')
  }
  return at
}

export function checkDatapack(entries: ZipEntry[]): void {
  if (!entries.some((e) => e.path === 'pack.mcmeta')) throw bad('no pack.mcmeta')
  for (const { path } of entries) if (!/^(?:pack\.(?:mcmeta|png)|data\/[a-z0-9_.-]+\/.+\.(?:json|mcfunction|nbt|mcmeta|txt))$/.test(path)) throw bad(`a data pack with ${path}`)
}

export const ownServerFiles: OwnServerFiles = {
  async mobs(dir) {
    const root = join(dir, ...PACKS)
    const found: { id: string; name: string }[] = []
    for (const id of (await readdir(root).catch(() => [])).filter((n) => /^[a-z0-9_]{1,64}$/.test(n)).sort()) {
      try {
        const mark = JSON.parse(await readFile(join(root, id, MARK), 'utf8')) as { madeBy?: unknown; name?: unknown }
        if (mark.madeBy === 'mc-world') found.push({ id, name: typeof mark.name === 'string' ? mark.name.slice(0, 40) : id })
      } catch {
        // not a mob of the site
      }
    }
    return found.slice(0, 200)
  },

  async putMob(dir, mob, zip) {
    const entries = readStoredZip(zip, 200)
    checkMobFiles(mob, entries)
    const packs = await realFolder(dir, PACKS), models = await realFolder(dir, MODELS)
    const place = join(packs, mob), model = join(models, `${mob}.bbmodel`)
    if ((await lstat(place).catch(() => null)) && !(await this.mobs(dir)).some((m) => m.id === mob)) throw new LauncherError('INVALID_INPUT', { details: 'another mob with this name is not from MC World' })
    // Beside the packs, so the plugin never reads a half of it.
    const work = await realFolder(dir, ['plugins', 'BetterMob', '.mc-world'])
    const fresh = join(work, `${mob}.new`), old = join(work, `${mob}.old`)
    await rm(fresh, { recursive: true, force: true })
    await rm(old, { recursive: true, force: true })
    await mkdir(fresh)
    const oldModel = await readFile(model).catch(() => null)
    let moved = false
    try {
      for (const { path, content } of entries) {
        if (path === MODEL) continue
        await mkdir(dirname(join(fresh, path)), { recursive: true })
        await writeFile(join(fresh, path), content, { flag: 'wx' })
      }
      if (await lstat(place).catch(() => null)) { await patiently(3000, () => rename(place, old)); moved = true }
      await patiently(3000, () => rename(fresh, place))
      await writeFile(`${model}.part`, entries.find((e) => e.path === MODEL)!.content)
      await patiently(3000, () => rename(`${model}.part`, model))
    } catch (e) {
      // Half of a mob is worse than none.
      if (moved) {
        await rm(place, { recursive: true, force: true })
        await rename(old, place).catch(() => undefined)
      }
      if (oldModel) await writeFile(model, oldModel).catch(() => undefined)
      throw e
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined)
    }
  },

  async removeMob(dir, mob) {
    if (!(await this.mobs(dir)).some((m) => m.id === mob)) return false
    await rm(join(dir, ...MODELS, `${mob}.bbmodel`), { force: true })
    await rm(join(dir, ...PACKS, mob), { recursive: true, force: true })
    return true
  },

  async putDatapack(dir, level, pack, zip) {
    checkDatapack(readStoredZip(zip))
    const folder = await realFolder(dir, [level, 'datapacks'])
    const place = join(folder, `${pack}.zip`)
    await writeFile(`${place}.part`, zip)
    try {
      await patiently(300, () => rename(`${place}.part`, place))
    } catch (e) {
      if (!isHeld(e)) throw e
      await rewrite(place, zip)
      await rm(`${place}.part`, { force: true })
    }
  },

  async removeDatapack(dir, level, pack, releaseMs = 20_000) {
    const place = join(dir, level, 'datapacks', `${pack}.zip`)
    if (!(await lstat(place).catch(() => null))) return false
    try {
      // The server has been told to turn the pack off and lets the file go when it has read the others again.
      await patiently(releaseMs, () => rm(place))
    } catch (e) {
      if (isHeld(e)) throw new LauncherError('ALREADY_RUNNING', { details: 'the server still holds the data pack' })
      throw e
    }
    return true
  },

  async datapackHash(dir, level, pack) {
    return hashFile(join(dir, level, 'datapacks', `${pack}.zip`), 'sha256')
  },
}
