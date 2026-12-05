import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createDefaultNodeInstallRuntime, executeInstallManifest } from '@xmcl/installer'
import type { InstallFile } from '@xmcl/installer'
import type { PinnedDownload, SkinFiles } from '@core/ports'

export type Downloader = (files: readonly PinnedDownload[], signal: AbortSignal) => Promise<void>

/** XMCL's installer: three attempts, checks size and SHA-256 of each download. `retryBaseDelay` is shortened in tests. */
export function xmclDownloader(opts: { retryBaseDelay?: number } = {}): Downloader {
  return async (files, signal) => {
    const list: InstallFile[] = files.map((f) => ({ path: f.path, urls: [f.url], size: f.size, checksum: { algorithm: 'sha256', value: f.sha256 }, trustExistingSize: false }))
    const retry = opts.retryBaseDelay !== undefined ? { retryBaseDelay: opts.retryBaseDelay, retryMaxDelay: opts.retryBaseDelay * 4 } : {}
    await executeInstallManifest({ schemaVersion: 1, tasks: [{ id: 'skins', type: 'files', files: list }] }, createDefaultNodeInstallRuntime({ signal }), { signal, attempts: 3, ...retry })
  }
}

async function sha256(path: string): Promise<string | null> {
  try {
    const h = createHash('sha256')
    for await (const chunk of createReadStream(path)) h.update(chunk as Buffer)
    return h.digest('hex')
  } catch {
    return null
  }
}

/** Valid = right size and SHA-256. The skin files are a few MB, so they are simply hashed before every launch. */
export async function isValid(f: PinnedDownload): Promise<boolean> {
  const s = await stat(f.path).catch(() => null)
  if (!s?.isFile() || s.size !== f.size) return false
  return (await sha256(f.path)) === f.sha256
}

export class FileSkinFiles implements SkinFiles {
  constructor(private readonly download: Downloader = xmclDownloader()) {}

  async ensure(files: readonly PinnedDownload[], signal: AbortSignal): Promise<void> {
    const missing: PinnedDownload[] = []
    for (const f of files) if (!(await isValid(f))) missing.push(f)
    if (missing.length === 0) return
    await this.download(missing, signal)
    for (const f of missing) if (!(await isValid(f))) throw new Error(`downloaded file does not match its pinned hash: ${f.url}`)
  }

  async list(dir: string): Promise<string[]> {
    try {
      return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw e
    }
  }

  async read(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }

  async write(path: string, text: string): Promise<boolean> {
    if ((await this.read(path)) === text) return false
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, path)
    return true
  }

  async remove(path: string): Promise<void> {
    await rm(path, { force: true })
  }
}
