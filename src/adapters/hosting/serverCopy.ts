import { constants } from 'node:fs'
import { copyFile, cp, lstat, mkdir, readFile, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ServerCopy } from '@core/services/MobSupport'
import { LauncherError } from '@shared/errors'
import { inspectProcess } from '../xmcl/runningGame'

/** Beside the world, so the player finds it with «Папка сервера». */
export const COPY = 'backup'
const NOTE = 'copy.json'
/** Paper, its libraries and what it makes of them at the first start. */
const PAPER_BYTES = 600 * 1024 * 1024
/** Everything the server keeps outside the world: who plays, who is banned, the settings. */
const SETTINGS = /^(?:server\.properties|eula\.txt|[a-z-]+\.json)$/
const PAPER_FILES = ['paper.jar', 'paper.jar.part', 'plugins', 'config', 'cache', 'versions', 'libraries', 'bukkit.yml', 'spigot.yml', 'commands.yml', 'help.yml', 'permissions.yml', 'version_history.json']
const HOW = `Это копия мира и настроек сервера. Лаунчер сделал её перед тем, как добавить поддержку мобов.

Как вернуть мир из копии:
1. Останови сервер в лаунчере.
2. Перенеси папку мира (обычно "world") из папки сервера в другое место.
3. Скопируй папку мира и файл server.properties отсюда в папку сервера.
4. Запусти сервер.

Всё, что построено после этой копии, останется только в перенесённой папке. Мобы продолжат работать.
`

/** Windows gives the files of a server back a moment after its end. */
const RETRY = { recursive: true, force: true, maxRetries: 20, retryDelay: 150 } as const
async function move(from: string, to: string): Promise<void> {
  for (let left = 20; ; left--) {
    try {
      return await rename(from, to)
    } catch (e) {
      if (!left || !['EPERM', 'EACCES', 'EBUSY'].includes((e as { code?: string }).code ?? '')) throw e
      await new Promise((r) => setTimeout(r, 150))
    }
  }
}

const kindOf = async (path: string) => {
  const info = await lstat(path).catch((e: unknown) => { if ((e as { code?: string }).code === 'ENOENT') return null; throw e })
  return info === null ? 'none' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other'
}

/** Files and bytes of a world; the lock of a running server is not a part of it. */
async function measure(root: string): Promise<{ files: number; bytes: number }> {
  let files = 0, bytes = 0
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) {
      const inner = await measure(path)
      files += inner.files
      bytes += inner.bytes
    } else if (entry.name !== 'session.lock') {
      files++
      bytes += (await lstat(path)).size
    }
  }
  return { files, bytes }
}

/** Shares the blocks with the original where the disk can do that. */
async function copyWorld(from: string, to: string): Promise<void> {
  await cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE, filter: (path) => !/[\\/]session\.lock$/.test(path) })
  const [was, is] = [await measure(from), await measure(to)]
  if (was.files !== is.files || was.bytes !== is.bytes) throw new LauncherError('UNKNOWN', { details: `the copy is not complete: ${is.files} of ${was.files} files` })
}

const settingsIn = async (dir: string) => {
  const found: string[] = []
  for (const name of await readdir(dir)) if (SETTINGS.test(name) && name !== NOTE && (await kindOf(join(dir, name))) === 'file') found.push(name)
  return found
}

export const serverCopy: ServerCopy = {
  names: (dir) => readdir(dir),

  async space(dir, level) {
    const world = join(dir, level), { bytes } = (await kindOf(world)) === 'folder' ? await measure(world) : { bytes: 0 }
    const disk = await statfs(dir)
    return { need: bytes + PAPER_BYTES, free: disk.bavail * disk.bsize }
  },

  async make(dir, level) {
    const world = join(dir, level), kind = await kindOf(world), place = join(dir, COPY), part = `${place}.part`, old = `${place}.old`
    // A world somewhere else, behind a link, could not be put back the same way.
    if (kind !== 'folder' && kind !== 'none') throw new LauncherError('INVALID_INPUT', { details: 'the world is not a plain folder' })
    await rm(part, RETRY)
    await mkdir(part)
    if (kind === 'folder') await copyWorld(world, join(part, level))
    for (const name of await settingsIn(dir)) await copyFile(join(dir, name), join(part, name))
    await writeFile(join(part, 'КАК ВЕРНУТЬ.txt'), HOW)
    await writeFile(join(part, NOTE), JSON.stringify({ madeAt: new Date().toISOString(), level, world: kind === 'folder' }))
    await rm(old, RETRY)
    if ((await kindOf(place)) !== 'none') await move(place, old)
    await move(part, place)
    await rm(old, RETRY)
  },

  async restore(dir, level) {
    const place = join(dir, COPY), world = join(dir, level)
    const note = JSON.parse(await readFile(join(place, NOTE), 'utf8')) as { level?: unknown; world?: unknown }
    // Nothing is removed until it is certain that there is something to put in its place.
    if (note.level !== level || (note.world === true && (await kindOf(join(place, level))) !== 'folder')) throw new LauncherError('UNKNOWN', { details: 'the copy of the world is not there' })
    await rm(world, RETRY)
    if (note.world === true) await copyWorld(join(place, level), world)
    for (const name of await settingsIn(place)) await copyFile(join(place, name), join(dir, name))
  },

  async clean(dir, before) {
    for (const name of PAPER_FILES) if (!before.includes(name)) await rm(join(dir, name), RETRY)
    await rm(join(dir, `${COPY}.part`), RETRY)
  },

  async endStray(pid) {
    // When nobody can tell, this throws, and the world is not touched.
    const ours = async () => /-jar paper\.jar nogui/.test((await inspectProcess(pid))?.command ?? '')
    if (!(await ours())) return
    process.kill(pid, 'SIGKILL')
    for (let left = 50; await ours(); left--) {
      if (!left) throw new LauncherError('UNKNOWN', { details: 'the old server does not end' })
      await new Promise((r) => setTimeout(r, 200))
    }
  },
}
