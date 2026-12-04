import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { LauncherError } from '@shared/errors'
import { SERVERS_URL, parseServerList } from '@shared/servers'
import type { ServerList } from '@shared/servers'
import type { ServerListSource } from '@core/ports'
import type { CachedServerList, ServerListCache } from '@core/services/ServerService'

export const SERVERS_TIMEOUT_MS = 10_000
/** The list is a few hundred bytes; anything far bigger is not it. */
const MAX_BODY_BYTES = 256 * 1024

/** The site's server list over `fetch`, 10 s timeout, JSON only. */
export class HttpServerListSource implements ServerListSource {
  constructor(private readonly url: string = SERVERS_URL, private readonly fetchImpl: typeof fetch = fetch) {}

  async fetch(signal?: AbortSignal): Promise<ServerList> {
    const timeout = AbortSignal.timeout(SERVERS_TIMEOUT_MS)
    const res = await this.fetchImpl(this.url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { accept: 'application/json' },
      redirect: 'follow',
    })
    if (!res.ok) throw new LauncherError('DOWNLOAD_FAILED', { details: `HTTP ${res.status} from ${this.url}` })
    const type = res.headers.get('content-type') ?? ''
    if (!/\bjson\b/i.test(type)) throw new LauncherError('DOWNLOAD_FAILED', { details: `${this.url} answered ${type || 'without a content type'}, not JSON` })
    const text = await res.text()
    if (text.length > MAX_BODY_BYTES) throw new LauncherError('DOWNLOAD_FAILED', { details: 'server list is too large' })
    return parseServerList(JSON.parse(text))
  }
}

/** `cache/servers.json` holding `{ fetchedAt, list }`; written atomically, re-validated on read. */
export class FileServerListCache implements ServerListCache {
  constructor(private readonly file: string) {}

  async read(): Promise<CachedServerList | undefined> {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as { fetchedAt?: unknown; list?: unknown }
      if (typeof parsed.fetchedAt !== 'number') return undefined
      return { fetchedAt: parsed.fetchedAt, list: parseServerList(parsed.list) }
    } catch {
      return undefined
    }
  }

  async write(entry: CachedServerList): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, JSON.stringify(entry))
    await rename(tmp, this.file)
  }
}
