import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parse } from 'yaml'
import type { OwnServerFiles } from '@core/services/OwnServerActions'
import { LauncherError } from '@shared/errors'
import { hashFile } from './serverJars'
import { readStoredZip } from './storedZip'
import type { ZipEntry } from './storedZip'

const PACKS = ['plugins', 'BetterMob', 'packs'], MODELS = ['plugins', 'BetterModel', 'models']
/** The site leaves it in the folder of every mob it made. */
const MARK = 'mc-world.json', MODEL = 'model.bbmodel'
const bad = (why: string): LauncherError => new LauncherError('CHECKSUM_MISMATCH', { details: `the file from MC World is not accepted: ${why}` })

/** A folder that a link could lead out of the server is not written to. */
async function realFolder(root: string, parts: string[]): Promise<string> {
  let at = root
  for (const part of parts) {
    at = join(at, part)
    await mkdir(at).catch((e: unknown) => { if ((e as { code?: string }).code !== 'EEXIST') throw e })
    if (!(await lstat(at)).isDirectory()) throw bad('a folder of the server is a link')
  }
  return at
}

/** Every text inside a YAML file. */
function* texts(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value
  else if (Array.isArray(value)) for (const item of value) yield* texts(item)
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { yield key; yield* texts(item) }
}

/** BetterMob can run console commands from a skill; the mob builder never does, so such a mob is refused. */
function assertHarmless(content: Buffer): void {
  let value: unknown
  try {
    value = parse(content.toString('utf8'), { maxAliasCount: 0 })
  } catch {
    throw bad('a mob file')
  }
  for (const text of texts(value)) if (/(?:^|[^a-z])command\s*[{[]|command_block/i.test(text)) throw bad('a mob with commands')
}

export function checkMobFiles(mob: string, entries: ZipEntry[]): void {
  const allowed = new RegExp(`^(?:mc-world\\.json|pack\\.mcmeta|model\\.bbmodel|(?:mobs|skills)/[a-z0-9_]{1,80}\\.yml|assets/mob_${mob}/sounds\\.json|assets/mob_${mob}/sounds/s\\d{1,4}\\.ogg)$`)
  for (const { path, content } of entries) {
    if (!allowed.test(path)) throw bad(`a mob with ${path}`)
    if (path.endsWith('.yml')) assertHarmless(content)
  }
  const names = new Set(entries.map((e) => e.path))
  if (!names.has(MARK) || !names.has(MODEL) || !names.has(`mobs/${mob}.yml`)) throw bad('an incomplete mob')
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
      if (await lstat(place).catch(() => null)) { await rename(place, old); moved = true }
      await rename(fresh, place)
      await writeFile(`${model}.part`, entries.find((e) => e.path === MODEL)!.content)
      await rename(`${model}.part`, model)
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
    await rename(`${place}.part`, place)
  },

  async removeDatapack(dir, level, pack) {
    const place = join(dir, level, 'datapacks', `${pack}.zip`)
    if (!(await lstat(place).catch(() => null))) return false
    await rm(place)
    return true
  },

  async datapackHash(dir, level, pack) {
    return hashFile(join(dir, level, 'datapacks', `${pack}.zip`), 'sha256')
  },
}
