import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_CONFIG_BYTES, MAX_CONFIG_FILES, configPathSchema, formatByName, isPlainName } from '@shared/configs'
import type { ConfigDocument, ConfigEntry } from '@shared/configs'
import { actualFormat, checkConfig } from '@shared/configText'
import { LauncherError } from '@shared/errors'
import type { ConfigOwner, ConfigPlace } from '@core/services/Addons'
import { patiently } from '../hosting/ownServerFiles'
import { realish } from '../paths'

const missing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as { code?: string }).code ?? '')
const unreadable = (details: string): LauncherError => new LauncherError('CONFIG_UNREADABLE', { details })
const changed = (): LauncherError => new LauncherError('CONFIG_CHANGED')
const hash = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')
/** One name for disks where letters of any case and both ways to write «й» are the same file. */
const fold = (name: string): string => name.normalize('NFC').toLowerCase()
/** `Fabric API`, `fabric-api` and `fabric_api` are one name. */
const squeeze = (name: string): string => fold(name).replace(/[-_. ]+/g, '')
/** What authors add to the name of the mod when it has a few files. */
const SUFFIX = /[-_.](?:client|server|common|config|options|settings|main|general|mixins?)$/

/** Whose file it is, only when the name leaves no doubt. */
export function ownerOf(path: string, { base, owners }: Pick<ConfigPlace, 'base' | 'owners'>): ConfigOwner | null {
  const only = (found: ConfigOwner[]): ConfigOwner | null => {
    const one = found.length > 1 ? found.filter((owner) => owner.enabled) : found
    return one.length === 1 ? one[0]! : null
  }
  const promised = owners.filter((owner) => owner.files?.some((file) => fold(file.path) === fold(path)))
  if (promised.length) return only(promised)
  const [, name = '', inside] = path.split('/')
  if (base === 'plugins') {
    // The rule of Bukkit itself: `plugins/<the name in plugin.yml>`.
    return inside === undefined ? null : only(owners.filter((owner) => owner.ids[0] !== undefined && fold(owner.ids[0]).replace(/ /g, '_') === fold(name)))
  }
  const stem = inside === undefined ? fold(name).replace(/\.[^.]+$/, '') : fold(name)
  const called = (word: string) => owners.filter((owner) => [...owner.ids, owner.name].some((id) => id && squeeze(id) === squeeze(word)))
  const exact = called(stem)
  return exact.length ? only(exact) : SUFFIX.test(stem) ? only(called(stem.replace(SUFFIX, ''))) : null
}

/**
 * The settings of mods and plugins: only text files of known kinds inside `plugins/` or `config/` of the folder the main process has chosen.
 * Links are never followed. The version before the last save waits in the folder of the launcher: beside the file a plugin could load it.
 */
export class ConfigFiles {
  private readonly queue = new Map<string, Promise<unknown>>()

  constructor(private readonly previousDir: string, private readonly retryMs = 1500) {}

  /** One change of a file at a time. */
  private alone<T>(key: string, work: () => Promise<T>): Promise<T> {
    const run = (this.queue.get(key) ?? Promise.resolve()).then(work, work)
    const end = run.catch(() => undefined).then(() => { if (this.queue.get(key) === end) this.queue.delete(key) })
    this.queue.set(key, end)
    return run
  }

  async list(place: ConfigPlace): Promise<ConfigEntry[]> {
    const paths: string[] = []
    let folders = 0
    // Level by level: the main files are nearer.
    for (let level = [place.base as string]; level.length && paths.length < MAX_CONFIG_FILES; ) {
      const next: string[] = []
      for (const folder of level) {
        if (++folders > MAX_CONFIG_FILES) break
        const at = join(place.dir, ...folder.split('/'))
        if (!(await lstat(at).catch(() => null))?.isDirectory()) continue
        for (const entry of (await readdir(at, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
          const path = `${folder}/${entry.name}`
          if (!isPlainName(entry.name) || this.closed(path, place)) continue
          if (entry.isDirectory()) next.push(path)
          else if (entry.isFile() && configPathSchema.safeParse(path).success) paths.push(path)
        }
      }
      level = next
    }
    const there = new Set(paths.map(fold))
    const promised = place.owners.flatMap((owner) => (owner.files ?? []).filter((file) => file.path.startsWith(`${place.base}/`)))
    return [
      ...paths.slice(0, MAX_CONFIG_FILES).map((path): ConfigEntry => {
        const owner = ownerOf(path, place)
        return { path, owner: owner?.key ?? null, title: this.titleOf(path, owner), exists: true }
      }),
      ...promised.filter((file) => !there.has(fold(file.path))).map((file): ConfigEntry => ({ path: file.path, owner: ownerOf(file.path, place)?.key ?? null, title: file.title, exists: false })),
    ].sort((a, b) => Number(b.title !== null) - Number(a.title !== null))
  }

  private titleOf(path: string, owner: ConfigOwner | null): string | null {
    return owner?.files?.find((file) => fold(file.path) === fold(path))?.title ?? null
  }

  /** The launcher itself looks after these files. */
  private closed(path: string, place: ConfigPlace): boolean {
    return place.owners.some((owner) => owner.locked) && ownerOf(`${path}/x`, place)?.locked === true
  }

  /** The file on the disk; every folder on the way must be a folder and not a link. */
  private async locate(path: string, place: ConfigPlace): Promise<string> {
    if (!configPathSchema.safeParse(path).success || !path.startsWith(`${place.base}/`) || this.closed(path.split('/').slice(0, 2).join('/'), place)) throw new LauncherError('INVALID_INPUT', { details: 'not a settings file' })
    let at = place.dir
    const parts = path.split('/')
    for (const [i, part] of parts.entries()) {
      at = join(at, part)
      const info = await lstat(at)
      if (i < parts.length - 1 ? !info.isDirectory() : !info.isFile()) throw unreadable('a link or not a plain file')
    }
    return at
  }

  private async bytes(file: string): Promise<{ bytes: Buffer; mode: number }> {
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await handle.stat()
      if (!info.isFile()) throw unreadable('not a plain file')
      if (info.size > MAX_CONFIG_BYTES) throw unreadable('the file is too big')
      return { bytes: await handle.readFile(), mode: info.mode & 0o777 }
    } finally {
      await handle.close()
    }
  }

  private text(bytes: Buffer): { text: string; bom: string; crlf: boolean } {
    let raw: string
    try {
      raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      throw unreadable('not a text')
    }
    if (raw.includes('\0')) throw unreadable('not a text')
    const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '', text = raw.slice(bom.length).replace(/\r\n?/g, '\n')
    return { text, bom, crlf: raw.split('\r\n').length * 2 > text.split('\n').length + 1 }
  }

  private previousFile(place: ConfigPlace, path: string): string {
    return join(this.previousDir, hash(realish(place.dir)), hash(fold(path)))
  }

  private async previous(place: ConfigPlace, path: string): Promise<Buffer | null> {
    const file = this.previousFile(place, path)
    return (await lstat(file).catch(() => null))?.isFile() ? readFile(file) : null
  }

  async read(place: ConfigPlace, path: string): Promise<ConfigDocument> {
    const { bytes } = await this.locate(path, place).then((file) => this.bytes(file)).catch((e: unknown) => { throw missing(e) ? unreadable('the file is not there') : e })
    const { text } = this.text(bytes), owner = ownerOf(path, place), previous = await this.previous(place, path)
    const promised = owner?.files?.find((file) => fold(file.path) === fold(path))
    return {
      path, title: promised?.title ?? null, format: actualFormat(promised?.format ?? formatByName(path)!, text), text, revision: hash(bytes),
      previous: previous !== null && !previous.equals(bytes), fields: promised?.fields ?? [],
    }
  }

  /** Puts the new content in the place of the old one, which becomes the previous version. */
  private replace(place: ConfigPlace, path: string, revision: string, make: (now: Buffer) => Promise<Buffer> | Buffer): Promise<ConfigDocument> {
    return this.alone(this.previousFile(place, path), async () => {
      const now = () => this.locate(path, place).then((file) => this.bytes(file).then((found) => ({ ...found, file }))).catch((e: unknown) => { throw missing(e) ? changed() : e })
      const { bytes, mode, file } = await now()
      if (hash(bytes) !== revision) throw changed()
      const next = await make(bytes)
      if (next.equals(bytes)) return this.read(place, path)
      if (next.length > MAX_CONFIG_BYTES) throw unreadable('the file is too big')
      const old = this.previousFile(place, path), temp = `${file}.${randomUUID()}.tmp`
      await mkdir(join(old, '..'), { recursive: true, mode: 0o700 })
      try {
        await this.write(temp, next, mode)
        // The key of a service may be inside: nobody else reads it.
        await this.write(`${old}.new`, bytes, 0o600)
        // The program may have written it while the player was thinking.
        if (hash((await now()).bytes) !== revision) throw changed()
        await rename(`${old}.new`, old)
        await patiently(this.retryMs, () => rename(temp, file))
      } finally {
        await rm(temp, { force: true }).catch(() => undefined)
        await rm(`${old}.new`, { force: true }).catch(() => undefined)
      }
      return this.read(place, path)
    })
  }

  private async write(file: string, bytes: Buffer, mode: number): Promise<void> {
    await rm(file, { force: true })
    const handle = await open(file, 'wx', mode)
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await chmod(file, mode)
  }

  save(place: ConfigPlace, path: string, text: string, revision: string, force: boolean): Promise<ConfigDocument> {
    return this.replace(place, path, revision, async (now) => {
      const was = this.text(now), { format } = await this.read(place, path)
      if (text === was.text) return now
      const problem = force ? null : checkConfig(format, text)
      if (problem) throw new LauncherError('CONFIG_BROKEN', { params: { line: problem.line } })
      return Buffer.from(was.bom + (was.crlf ? text.replace(/\n/g, '\r\n') : text), 'utf8')
    })
  }

  /** Back to the previous version; the one of now takes its place, so this can be undone the same way. */
  restore(place: ConfigPlace, path: string, revision: string): Promise<ConfigDocument> {
    return this.replace(place, path, revision, async () => {
      const previous = await this.previous(place, path)
      if (!previous) throw new LauncherError('INVALID_INPUT', { details: 'there is no previous version' })
      return previous
    })
  }
}
