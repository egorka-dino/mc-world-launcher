import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, cp, lstat, mkdir, readFile, readdir, rm, rmdir, statfs, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import type { CopyPlace, ServerCopy } from '@core/services/MobSupport'
import { LauncherError } from '@shared/errors'
import type { AddonKind } from '@shared/mods'
import { ADDONS_MANIFEST } from './serverAddons'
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
/** What else belongs to the state of the server, under its real names: plugins or mods, and the parts of the world Paper keeps beside it. */
const REST = 'files'
const PARTS = ['_nether', '_the_end']
const BESIDE: Record<AddonKind, string[]> = { plugin: [PLUGINS], 'server-mod': ['mods', 'config'] }
/** For what a server writes while the copy is being looked at, and for the new files. */
const SPARE_BYTES = 200 * 1024 * 1024
/** Paper, its libraries and what it makes of them at the first start. */
const PAPER_BYTES = 600 * 1024 * 1024
/** The plugins and the libraries they download. */
const PLUGIN_BYTES = 100 * 1024 * 1024
/** Everything the server keeps outside the world: who plays, who is banned, the settings. */
const SETTINGS = /^(?:server\.properties|eula\.txt|[a-z-]+\.json)$/
/** What Finder and Explorer leave wherever they look. */
const JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
const how = (level: string, rest: readonly string[]) => rest.length ? howWithAll(level) : `Это копия мира и настроек сервера. Лаунчер сделал её перед тем, как добавить поддержку мобов.

Как вернуть мир из копии:
1. Останови сервер в лаунчере.
2. Перенеси папку мира "${level}" из папки сервера в другое место.
3. Скопируй папку "world" и файл server.properties отсюда в папку сервера.${level === WORLD ? '' : `\n   Папку "world" переименуй в "${level}".`}
4. Запусти сервер.

Всё, что построено после этой копии, останется только в перенесённой папке. Мобы продолжат работать.
`
const howWithAll = (level: string) => `Это копия мира, настроек, плагинов и модов сервера. Лаунчер сделал её перед обновлением или перед возвратом из прошлой копии.

Проще всего вернуть её в лаунчере: останови сервер, открой его плагины или моды и нажми значок с часами.

Если нужно вернуть вручную:
1. Останови сервер в лаунчере.
2. Перенеси папку мира "${level}" и всё, что лежит здесь в папке "files", из папки сервера в другое место.
3. Скопируй папку "world", файл server.properties и всё из папки "files" отсюда в папку сервера.${level === WORLD ? '' : `\n   Папку "world" переименуй в "${level}".`}
4. Запусти сервер.
`

interface Note { madeBy: string; server: string; id: string; complete: boolean; madeAt: string; level: string; world: { files: number; bytes: number } | null; entries: string[]; rest?: { name: string; files: number; bytes: number }[] }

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

/** The same of one file or a folder; null — there is neither, or it is a link. */
async function sizeOf(path: string): Promise<{ files: number; bytes: number } | null> {
  const kind = await kindOf(path)
  return kind === 'folder' ? measure(path) : kind === 'file' ? { files: 1, bytes: (await lstat(path)).size } : null
}

/** Shares the blocks with the original where the disk can do that. */
async function copyAll(from: string, to: string): Promise<{ files: number; bytes: number }> {
  await cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE, filter: (path) => !/[\\/]session\.lock$/.test(path) })
  const [was, is] = [await sizeOf(from), await sizeOf(to)]
  if (!was || !is) throw new LauncherError('UNKNOWN', { details: 'the copy is not there' })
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
  if (names.some((n) => ![WORLD, REST, HOW_NAME, NOTE].includes(n) && !SETTINGS.test(n))) return
  if (note.complete) {
    const world = (await kindOf(join(place, WORLD))) === 'folder' ? await measure(join(place, WORLD)) : null
    if (names.length !== note.entries.length || names.some((n) => !note.entries.includes(n)) || world?.files !== note.world?.files || world?.bytes !== note.world?.bytes) return
    for (const { name: part, files, bytes } of note.rest ?? []) {
      const now = await sizeOf(join(place, REST, part))
      if (now?.files !== files || now.bytes !== bytes) return
    }
  }
  await rm(place, RETRY)
}

/** A name in the folder of the server and nothing that leads out of it. */
const PLAIN = (name: string): boolean => basename(name) === name && name !== '.' && name !== '..'

/** What there is to copy beside the world and the settings. */
async function restOf(dir: string, level: string, kind: AddonKind): Promise<string[]> {
  const found: string[] = []
  for (const name of [...BESIDE[kind], ...PARTS.map((end) => level + end)]) if (PLAIN(name) && !['none', 'other'].includes(await kindOf(join(dir, name)))) found.push(name)
  return found
}

async function copiesOf(dir: string): Promise<{ name: string; note: Note }[]> {
  const found: { name: string; note: Note }[] = []
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const note = await noteOf(dir, name)
    if (note) found.push({ name, note })
  }
  return found
}

async function make(dir: string, level: string, { name, id }: CopyPlace, rest: readonly string[] = [], keep?: CopyPlace): Promise<void> {
  const world = worldIn(dir, level), kind = await kindOf(world), place = join(dir, name)
  // A world somewhere else, behind a link, could not be put back the same way.
  if (kind !== 'folder' && kind !== 'none') throw new LauncherError('INVALID_INPUT', { details: 'the world is not a plain folder' })
  // Fails when somebody has taken the name since.
  await mkdir(place)
  const note: Note = { madeBy: MADE_BY, server: basename(dir), id, complete: false, madeAt: new Date().toISOString(), level, world: null, entries: [] }
  await writeFile(join(place, NOTE), JSON.stringify(note), { flag: 'wx' })
  if (kind === 'folder') note.world = await copyAll(world, join(place, WORLD))
  for (const file of await settingsIn(dir)) await copyFile(join(dir, file), join(place, file), constants.COPYFILE_EXCL)
  if (rest.length) {
    await mkdir(join(place, REST))
    note.rest = []
    for (const part of rest) note.rest.push({ name: part, ...await copyAll(join(dir, part), join(place, REST, part)) })
  }
  await writeFile(join(place, HOW_NAME), how(level, rest), { flag: 'wx' })
  note.complete = true
  note.entries = (await readdir(place)).filter((n) => !JUNK.has(n))
  await writeFile(join(place, NOTE), JSON.stringify(note))
  // The new one is ready, so the earlier ones may go. A copy that cannot be removed is no reason to stop.
  for (const other of await readdir(dir)) {
    const old = other === name || other === keep?.name ? null : await noteOf(dir, other)
    if (old) await remove(dir, other, old).catch(() => undefined)
  }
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

  make: (dir, level, place) => make(dir, level, place),

  async save(dir, level, kind, keep) {
    const world = worldIn(dir, level), rest = await restOf(dir, level, kind), disk = await statfs(dir)
    let need = SPARE_BYTES
    for (const path of [world, ...rest.map((name) => join(dir, name))]) need += (await sizeOf(path))?.bytes ?? 0
    const free = disk.bavail * disk.bsize
    if (free < need) throw new LauncherError('DISK_FULL', { details: `the copy of the server needs ${need} bytes, ${free} are free` })
    const place = await serverCopy.place(dir, level)
    try {
      await make(dir, level, place, rest, keep)
    } catch (e) {
      await serverCopy.discard(dir, place).catch(() => undefined)
      throw e
    }
  },

  async latest(dir, level) {
    const all = await copiesOf(dir)
    const [last] = all.filter(({ note }) => note.complete && note.level === level).sort((a, b) => b.note.madeAt.localeCompare(a.note.madeAt))
    return last ? { name: last.name, id: last.note.id, madeAt: last.note.madeAt } : null
  },

  async drop(dir, { name, id }) {
    const note = await noteOf(dir, name)
    if (note?.id === id) await remove(dir, name, note)
  },

  async tidy(dir) {
    for (const { name, note } of await copiesOf(dir)) if (!note.complete) await remove(dir, name, note)
  },

  async discard(dir, { name, id }) {
    const note = await noteOf(dir, name)
    if (note?.id === id && !note.complete) await remove(dir, name, note)
    // Ended before the note was written: goes only while it is empty.
    else if (!note && (await kindOf(join(dir, name))) === 'folder') await rmdir(join(dir, name)).catch(() => undefined)
  },

  async restore(dir, level, { name, id }, whole = false) {
    const place = join(dir, name), world = worldIn(dir, level), note = await noteOf(dir, name)
    // Nothing is removed until it is certain that there is something to put in its place.
    const there = (await kindOf(join(place, WORLD))) === 'folder' ? await measure(join(place, WORLD)) : null
    if (note?.id !== id || !note.complete || note.level !== level || (note.world && (!there || there.files < note.world.files || there.bytes < note.world.bytes))) throw new LauncherError('UNKNOWN', { details: 'the copy of the world is not there' })
    const rest = note.rest ?? []
    for (const part of rest) {
      const now = PLAIN(part.name) ? await sizeOf(join(place, REST, part.name)) : null
      if (!now || now.files < part.files || now.bytes < part.bytes) throw new LauncherError('UNKNOWN', { details: `the copy of ${part.name} is not there` })
    }
    await rm(world, RETRY)
    if (note.world) await copyAll(join(place, WORLD), world)
    // The list of the plugins belongs to the plugins: a copy without them leaves both as they are.
    for (const file of note.entries) if (SETTINGS.test(file) && file !== NOTE && !(whole && !note.rest && file === ADDONS_MANIFEST)) await copyFile(join(place, file), join(dir, file))
    for (const part of rest) {
      await rm(join(dir, part.name), RETRY)
      await copyAll(join(place, REST, part.name), join(dir, part.name))
    }
    if (whole) for (const part of PARTS.map((end) => level + end)) if (!rest.some((one) => one.name === part) && (await kindOf(join(dir, part))) === 'folder') await rm(join(dir, part), RETRY)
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
