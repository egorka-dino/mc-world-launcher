import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Logger } from '@core/ports'
import { MC_WORLD_ORIGIN } from '../accounts/mcWorld'
import { isValid, xmclDownloader } from '../skins/fileSkinFiles'

const filename = 'MC World Workshop.zip'
const packId = `file/${filename}`
const supported = new Set(['26.3', '26.4'])
const manifestSchema = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.int().positive(),
  versions: z.array(z.string()),
})

async function regularFile(path: string): Promise<boolean> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return false
  if (!info.isFile()) throw new Error(`expected a regular file at ${path}`)
  return true
}

function updatePackList(options: string, key: string, enable: boolean): string {
  const pattern = new RegExp(`^${key}:([^\\r\\n]*)`, 'm')
  const match = pattern.exec(options)
  if (!match) {
    if (!enable) return options
    const newline = options.includes('\r\n') ? '\r\n' : '\n'
    const separator = options && !options.endsWith('\n') ? newline : ''
    return `${options}${separator}${key}:${JSON.stringify([packId])}${newline}`
  }
  const packs = z.array(z.string()).parse(JSON.parse(match[1]!))
  const active = packs.includes(packId)
  if (active === enable) return options
  const next = enable ? [...packs, packId] : packs.filter((pack) => pack !== packId)
  return options.replace(pattern, () => `${key}:${JSON.stringify(next)}`)
}

export class WorkshopPack {
  private readonly download = xmclDownloader()

  constructor(private readonly logger: Logger, private readonly origin = MC_WORLD_ORIGIN) {}

  async prepare(gameDir: string, versionId: string, enabled: boolean): Promise<void> {
    const active = enabled && supported.has(versionId) && await this.refresh(gameDir, versionId)
    const path = join(gameDir, 'options.txt')
    const before = await regularFile(path) ? await readFile(path, 'utf8') : ''
    const selected = updatePackList(before, 'resourcePacks', active)
    const after = updatePackList(selected, 'incompatibleResourcePacks', false)
    if (after === before) return
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, after, { flag: 'wx' })
      await rename(temporary, path)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  private async refresh(gameDir: string, versionId: string): Promise<boolean> {
    const dir = join(gameDir, 'resourcepacks')
    const path = join(dir, filename)
    const cached = await regularFile(path)
    const temporary = `${path}.${randomUUID()}.download`
    try {
      const meta = await fetch(new URL('/api/items/resource-packs/current.json', this.origin), {
        redirect: 'error', signal: AbortSignal.timeout(5_000),
      })
      if (meta.status === 404) return false
      if (!meta.ok) throw new Error(`Workshop manifest returned HTTP ${meta.status}`)
      const { sha256, size, versions } = manifestSchema.parse(await meta.json())
      if (!versions.includes(versionId)) return false
      const url = new URL(`/api/items/resource-packs/${sha256}.zip`, this.origin).href
      if (cached && await isValid({ path, url, sha256, size })) return true
      await mkdir(dir, { recursive: true })
      await this.download([{ path: temporary, url, sha256, size }], AbortSignal.timeout(45_000))
      if (!await isValid({ path: temporary, url, sha256, size })) throw new Error('Workshop ZIP checksum mismatch')
      await rename(temporary, path)
      this.logger.info('updated Workshop resource pack', { versionId, sha256 })
      return true
    } catch (error) {
      this.logger.warn('could not refresh Workshop resource pack', { cached, error: error instanceof Error ? error.message : String(error) })
      return cached
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
