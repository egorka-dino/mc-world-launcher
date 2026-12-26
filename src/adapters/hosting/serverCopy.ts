import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, cp, lstat, mkdir, readFile, readdir, rm, rmdir, statfs, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import type { ServerCopy } from '@core/services/MobSupport'
import { LauncherError } from '@shared/errors'
import { PLUGINS, putBack, removeOurPaper } from './paperServer'
import { inspectProcess } from '../xmcl/runningGame'

/**
 * In the folder of the server, so the player finds it with «Папка сервера». No world can have this name: `level-name` has no brackets
 * (`levelName`), and `freeName` checks once more. A folder that is already there is never written to: the next number is taken.
 */
export const COPY = 'backup (MC World)'
const COPY_NAME = /^backup \(MC World\)(?: \d{1,4})?$/
/** Our mark. A folder without it, or with anything of somebody else inside, is not touched. */
const NOTE = 'copy.json', MADE_BY = 'mc-world-launcher', HOW_NAME = 'КАК ВЕРНУТЬ.txt'
/** The world inside the copy, whatever its real name is. */
const WORLD = 'world'
/** Paper, its libraries and what it makes of them at the first start. */
const PAPER_BYTES = 600 * 1024 * 1024
/** The plugins and the libraries they download. */
const PLUGIN_BYTES = 100 * 1024 * 1024
/** Everything the server keeps outside the world: who plays, who is banned, the settings. */
const SETTINGS = /^(?:server\.properties|eula\.txt|[a-z-]+\.json)$/
/** What Finder and Explorer leave wherever they look. */
const JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
const how = (level: string) => `Это копия мира и настроек сервера. Лаунчер сделал её перед тем, как добавить поддержку мобов.

Как вернуть мир из копии:
1. Останови сервер в лаунчере.
2. Перенеси папку мира "${level}" из папки сервера в другое место.
3. Скопируй папку "world" и файл server.properties отсюда в папку сервера.${level === WORLD ? '' : `\n   Папку "world" переименуй в "${level}".`}
4. Запусти сервер.

Всё, что построено после этой копии, останется только в перенесённой папке. Мобы продолжат работать.
`

interface Note { madeBy: string; server: string; id: string; complete: boolean; madeAt: string; level: string; world: { files: number; bytes: number } | null; entries: string[] }

/** Windows gives the files of a server back a moment after its end. */
const RETRY = { recursive: true, force: true, maxRetries: 20, retryDelay: 150 } as const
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
    } else if (entry.name !== 'session.lock' && !JUNK.has(entry.name)) {
      files++
      bytes += (await lstat(path)).size
    }
  }
  return { files, bytes }
}

/** Shares the blocks with the original where the disk can do that. */
async function copyWorld(from: string, to: string): Promise<{ files: number; bytes: number }> {
  await cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE, filter: (path) => !/[\\/]session\.lock$/.test(path) })
  const [was, is] = [await measure(from), await measure(to)]
  if (was.files !== is.files || was.bytes !== is.bytes) throw new LauncherError('UNKNOWN', { details: `the copy is not complete: ${is.files} of ${was.files} files` })
  return is
}

/** One name for the disks of Mac and Windows, where letters of any case and both ways to write «й» are the same file. */
const fold = (name: string) => name.normalize('NFC').toLowerCase()

/** The world, only inside the folder of the server: never the folder itself and never the place of a copy. */
function worldIn(dir: string, level: string): string {
  const world = join(dir, level), parts = relative(dir, world).split(sep)
  if (!parts[0] || parts[0] === '..' || dirname(world) === world || COPY_NAME.test(parts[0]) || fold(parts[0]).startsWith(fold(COPY))) throw new LauncherError('INVALID_INPUT', { details: 'the world is not in a folder of its own' })
  return world
}

const settingsIn = async (dir: string) => {
  const found: string[] = []
  for (const name of await readdir(dir)) if (SETTINGS.test(name) && name !== NOTE && (await kindOf(join(dir, name))) === 'file') found.push(name)
  return found
}

/** The note of a copy made here for this very server, or nothing. */
async function noteOf(dir: string, name: string): Promise<Note | null> {
  if (!COPY_NAME.test(name) || (await kindOf(join(dir, name))) !== 'folder' || (await kindOf(join(dir, name, NOTE))) !== 'file') return null
  const note = await readFile(join(dir, name, NOTE), 'utf8').then((text) => JSON.parse(text) as Note | null).catch(() => null)
  return note?.madeBy === MADE_BY && note.server === basename(dir) && typeof note.id === 'string' ? note : null
}

/** Removes a copy only when nothing but the copy is in it. */
async function remove(dir: string, name: string, note: Note): Promise<void> {
  const place = join(dir, name), names = (await readdir(place)).filter((n) => !JUNK.has(n))
  if (names.some((n) => ![WORLD, HOW_NAME, NOTE].includes(n) && !SETTINGS.test(n))) return
  if (note.complete) {
    const world = (await kindOf(join(place, WORLD))) === 'folder' ? await measure(join(place, WORLD)) : null
    if (names.length !== note.entries.length || names.some((n) => !note.entries.includes(n)) || world?.files !== note.world?.files || world?.bytes !== note.world?.bytes) return
  }
  await rm(place, RETRY)
}

export const serverCopy: ServerCopy = {
  async names(dir) {
    const names = await readdir(dir), plugins = names.find((name) => fold(name) === PLUGINS)
    // `plugins/` itself says that the folder was looked into: the journals of 0.20.0 do not have it.
    return plugins && (await kindOf(join(dir, plugins))) === 'folder' ? [...names, `${PLUGINS}/`, ...(await readdir(join(dir, plugins))).map((name) => `${PLUGINS}/${name}`)] : names
  },

  async space(dir, level, paper) {
    const world = worldIn(dir, level), { bytes } = (await kindOf(world)) === 'folder' ? await measure(world) : { bytes: 0 }
    const disk = await statfs(dir)
    return { need: bytes + (paper ? PLUGIN_BYTES : PAPER_BYTES), free: disk.bavail * disk.bsize }
  },

  async place(dir, level) {
    worldIn(dir, level)
    const taken = new Set((await readdir(dir)).map(fold))
    for (let n = 1; ; n++) {
      const name = n === 1 ? COPY : `${COPY} ${n}`
      if (!taken.has(fold(name))) return { name, id: randomUUID() }
    }
  },

  async make(dir, level, { name, id }) {
    const world = worldIn(dir, level), kind = await kindOf(world), place = join(dir, name)
    // A world somewhere else, behind a link, could not be put back the same way.
    if (kind !== 'folder' && kind !== 'none') throw new LauncherError('INVALID_INPUT', { details: 'the world is not a plain folder' })
    // Fails when somebody has taken the name since.
    await mkdir(place)
    const note: Note = { madeBy: MADE_BY, server: basename(dir), id, complete: false, madeAt: new Date().toISOString(), level, world: null, entries: [] }
    await writeFile(join(place, NOTE), JSON.stringify(note), { flag: 'wx' })
    if (kind === 'folder') note.world = await copyWorld(world, join(place, WORLD))
    for (const file of await settingsIn(dir)) await copyFile(join(dir, file), join(place, file), constants.COPYFILE_EXCL)
    await writeFile(join(place, HOW_NAME), how(level), { flag: 'wx' })
    note.complete = true
    note.entries = (await readdir(place)).filter((n) => !JUNK.has(n))
    await writeFile(join(place, NOTE), JSON.stringify(note))
    // The new one is ready, so the earlier ones may go. A copy that cannot be removed is no reason to stop.
    for (const other of await readdir(dir)) {
      const old = other === name ? null : await noteOf(dir, other)
      if (old) await remove(dir, other, old).catch(() => undefined)
    }
  },

  async discard(dir, { name, id }) {
    const note = await noteOf(dir, name)
    if (note?.id === id && !note.complete) await remove(dir, name, note)
    // Ended before the note was written: goes only while it is empty.
    else if (!note && (await kindOf(join(dir, name))) === 'folder') await rmdir(join(dir, name)).catch(() => undefined)
  },

  async restore(dir, level, { name, id }) {
    const place = join(dir, name), world = worldIn(dir, level), note = await noteOf(dir, name)
    // Nothing is removed until it is certain that there is something to put in its place.
    const there = (await kindOf(join(place, WORLD))) === 'folder' ? await measure(join(place, WORLD)) : null
    if (note?.id !== id || !note.complete || note.level !== level || (note.world && (!there || there.files < note.world.files || there.bytes < note.world.bytes))) throw new LauncherError('UNKNOWN', { details: 'the copy of the world is not there' })
    await rm(world, RETRY)
    if (note.world) await copyWorld(join(place, WORLD), world)
    for (const file of note.entries) if (SETTINGS.test(file) && file !== NOTE) await copyFile(join(place, file), join(dir, file))
  },

  async clean(dir, before) {
    const were = new Set(before.map(fold))
    await removeOurPaper(dir, (name) => were.has(fold(name)))
    await putBack(dir, before, (name) => were.has(fold(name)))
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
