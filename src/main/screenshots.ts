import { randomUUID } from 'node:crypto'
import { constants, lstatSync, realpathSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { lstat, mkdir, open, opendir } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { LauncherError } from '@shared/errors'
import type { Screenshot, ScreenshotSize, TelegramShareResult } from '@shared/screenshots'

const MAX_FILE_BYTES = 48 * 1024 * 1024
const MAX_PIXELS = 40_000_000
const THUMBNAIL_CACHE_BYTES = 8 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex')

export interface ScreenshotPlatform {
  thumbnail(bytes: Buffer): string
  validate(bytes: Buffer): void
  copy(bytes: Buffer): Promise<void>
  shareTelegram(checkedPath: () => string, copy: () => Promise<void>): Promise<TelegramShareResult>
  openFolder(path: string): Promise<void>
  reveal(path: string): void
  trash(path: string): Promise<void>
}

interface Folder {
  setting: string
  path: string
  key: string
}

interface Item extends Screenshot {
  name: string
  version: string
  size: number
  sequence: number
}

const fileKey = (stat: Stats) => [stat.dev, stat.ino, stat.birthtimeMs].join(':')
// No ctime: macOS changes it by writing "last used" attributes when another app opens the file.
const version = (stat: Stats) => [fileKey(stat), stat.size, stat.mtimeMs].join(':')
const missing = (e: unknown) => (e as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
const stale = () => new LauncherError('SCREENSHOT_MISSING')
const broken = () => new LauncherError('SCREENSHOT_UNREADABLE')
const blocked = () => new LauncherError('PERMISSION_DENIED')

function isScreenshotName(name: string): boolean {
  return name === basename(name) && !/[\\/:]/.test(name) && /\.png$/i.test(name)
}

/** Java Edition puts capture time and an optional collision suffix in its PNG name. */
function captureOrder(name: string, mtime: number) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})\.(\d{2})\.(\d{2})(?:_(\d+))?\.png$/i.exec(name)
  const fallback = { takenAt: mtime, sequence: 0 }
  if (!parts) return fallback
  const [year, month, day, hour, minute, second] = parts.slice(1, 7).map(Number) as [number, number, number, number, number, number]
  const date = new Date(year, month - 1, day, hour, minute, second)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day ||
    date.getHours() !== hour || date.getMinutes() !== minute || date.getSeconds() !== second) return fallback
  return { takenAt: date.getTime(), sequence: Math.min(Number(parts[7] ?? 0), Number.MAX_SAFE_INTEGER) }
}

function checkPng(bytes: Buffer): void {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR' || !bytes.subarray(-12).equals(PNG_END)) throw broken()
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (width === 0 || height === 0 || Math.max(width, height) > 16_384 || width * height > MAX_PIXELS) throw broken()
}

export class Screenshots {
  private items = new Map<string, Item>()
  private folder: Folder | null = null
  private cached = new Map<string, string>()
  private cacheBytes = 0
  private listing: Promise<Screenshot[]> | undefined
  private thumbnailWork = new Map<string, Promise<string>>()
  private readingBytes = 0

  constructor(
    private readonly gameDir: () => string,
    private readonly platform: ScreenshotPlatform,
  ) {}

  private resolveFolder(): Folder | null {
    const setting = resolve(this.gameDir())
    try {
      // lstat rejects symlinks and Windows junctions at both selected directory levels.
      if (!lstatSync(setting).isDirectory()) throw blocked()
      const game = realpathSync(setting)
      const path = join(game, 'screenshots')
      const stat = lstatSync(path)
      if (!stat.isDirectory() || relative(path, realpathSync(path)) !== '') throw blocked()
      return { setting, path, key: fileKey(stat) }
    } catch (e) {
      if (missing(e)) return null
      throw e
    }
  }

  private isCurrent(folder: Folder): boolean {
    const current = this.resolveFolder()
    return current !== null && current.setting === folder.setting && current.path === folder.path && current.key === folder.key
  }

  list(): Promise<Screenshot[]> {
    this.listing ??= this.scan().finally(() => { this.listing = undefined })
    return this.listing
  }

  private async scan(): Promise<Screenshot[]> {
    const folder = this.resolveFolder()
    const old = folder && this.folder?.path === folder.path && this.folder.setting === folder.setting &&
      this.folder.key === folder.key ? new Map([...this.items.values()].map(item => [item.name, item])) : new Map<string, Item>()
    const items: Item[] = []
    if (folder) {
      try {
        const dir = await opendir(folder.path)
        const pending: string[] = []
        const readBatch = () => Promise.all(pending.splice(0).map(async name => {
          try {
            const stat = await lstat(join(folder.path, name))
            if (!stat.isFile() || stat.nlink !== 1) return
            const stamp = version(stat)
            const prev = old.get(name)
            items.push({
              id: prev?.version === stamp ? prev.id : randomUUID(),
              name, version: stamp, size: stat.size,
              ...captureOrder(name, stat.mtimeMs),
            })
          } catch (e) {
            if (!missing(e)) throw e
          }
        }))
        for await (const entry of dir) {
          if (!entry.isFile() || !isScreenshotName(entry.name)) continue
          pending.push(entry.name)
          if (pending.length === 16) await readBatch()
        }
        await readBatch()
      } catch (e) {
        if (!missing(e)) throw e
      }
      if (!this.isCurrent(folder)) throw new LauncherError('CANCELLED')
    }
    items.sort((a, b) => b.takenAt - a.takenAt || b.sequence - a.sequence || b.name.localeCompare(a.name, 'en', { numeric: true }))
    this.folder = folder
    this.items = new Map(items.map(item => [item.id, item]))
    for (const [id, value] of this.cached) {
      if (this.items.has(id)) continue
      this.cached.delete(id)
      this.cacheBytes -= value.length
    }
    return items.map(({ id, takenAt }) => ({ id, takenAt }))
  }

  private checked(id: string) {
    const item = this.items.get(id)
    const folder = this.folder
    if (!item || !folder || !this.isCurrent(folder) || !isScreenshotName(item.name)) throw stale()
    const path = join(folder.path, item.name)
    try {
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.nlink !== 1 || version(stat) !== item.version ||
        relative(path, realpathSync(path)) !== '') throw stale()
    } catch (e) {
      if (missing(e)) throw stale()
      throw e
    }
    return { item, path }
  }

  private async read<T>(id: string, consume: (bytes: Buffer) => T | Promise<T>): Promise<T> {
    const { item, path } = this.checked(id)
    if (item.size < 45 || item.size > MAX_FILE_BYTES) throw broken()
    if (this.readingBytes + item.size > 2 * MAX_FILE_BYTES) throw new LauncherError('CANCELLED')
    this.readingBytes += item.size
    try {
      const file = await open(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK))
      let bytes: Buffer
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.nlink !== 1 || version(stat) !== item.version) throw stale()
        bytes = Buffer.alloc(item.size)
        let offset = 0
        while (offset < bytes.length) {
          const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
          if (bytesRead === 0) throw broken()
          offset += bytesRead
        }
      } finally {
        await file.close()
      }
      this.checked(id)
      checkPng(bytes)
      return await consume(bytes)
    } catch (e) {
      if (missing(e) || (e as NodeJS.ErrnoException | undefined)?.code === 'ELOOP') throw stale()
      throw e
    } finally {
      this.readingBytes -= item.size
    }
  }

  async image(id: string, size: ScreenshotSize): Promise<string> {
    if (size === 'full') {
      return await this.read(id, bytes => {
        this.platform.validate(bytes)
        return 'data:image/png;base64,' + bytes.toString('base64')
      })
    }
    this.checked(id)
    const hit = this.cached.get(id)
    if (hit !== undefined) {
      this.cached.delete(id)
      this.cached.set(id, hit)
      return hit
    }
    const ongoing = this.thumbnailWork.get(id)
    if (ongoing) return ongoing
    const work = this.thumbnail(id).finally(() => this.thumbnailWork.delete(id))
    this.thumbnailWork.set(id, work)
    return work
  }

  private async thumbnail(id: string): Promise<string> {
    const image = await this.read(id, bytes => this.platform.thumbnail(bytes))
    if (image.length > THUMBNAIL_CACHE_BYTES || !this.items.has(id)) return image
    while (this.cacheBytes + image.length > THUMBNAIL_CACHE_BYTES) {
      const first = this.cached.entries().next().value
      if (!first) break
      this.cached.delete(first[0])
      this.cacheBytes -= first[1].length
    }
    this.cached.set(id, image)
    this.cacheBytes += image.length
    return image
  }

  async copy(id: string): Promise<void> {
    await this.read(id, bytes => this.platform.copy(bytes))
  }

  async shareTelegram(id: string): Promise<TelegramShareResult> {
    this.checked(id)
    return this.platform.shareTelegram(() => this.checked(id).path, () => this.copy(id))
  }

  reveal(id: string): void {
    this.platform.reveal(this.checked(id).path)
  }

  async trash(id: string): Promise<void> {
    // Trash the checked path via the OS. There is deliberately no permanent-delete fallback.
    await this.platform.trash(this.checked(id).path)
    // Let an in-flight scan publish before removing the ID from its snapshot.
    await this.listing?.catch(() => undefined)
    this.items.delete(id)
    const cached = this.cached.get(id)
    if (cached !== undefined) {
      this.cached.delete(id)
      this.cacheBytes -= cached.length
    }
  }

  async openFolder(): Promise<void> {
    const setting = resolve(this.gameDir())
    if (!this.resolveFolder()) {
      // Do not create a directory when the player opens the gallery. Opening the folder is an explicit action.
      await mkdir(join(setting, 'screenshots'), { recursive: true })
    }
    const folder = this.resolveFolder()
    if (!folder || folder.setting !== setting) throw new LauncherError('CANCELLED')
    await this.platform.openFolder(folder.path)
  }
}
