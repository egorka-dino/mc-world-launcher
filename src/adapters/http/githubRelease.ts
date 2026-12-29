import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { LauncherError } from '@shared/errors'
import { isReleaseFile } from '@shared/plugins'
import type { PluginFile } from '@shared/plugins'
import type { Transfer } from '@core/ports'

/** GitHub keeps the files of releases in its own storage and sends there. */
const STORAGE = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
const TIMEOUT_MS = 120_000

/** Writes a file of a release only as far as it is the promised one; returns its SHA-512. Addresses never get into errors: they may be signed. */
export async function downloadRelease(request: typeof fetch, file: PluginFile, destination: string, { signal: cancel, onBytes }: Transfer = {}): Promise<string> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS), signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout, failed = (details: string) => new LauncherError('DOWNLOAD_FAILED', { details: `GitHub release: ${details}` })
  let url = new URL(file.url)
  if (!isReleaseFile(file.url)) throw failed('not a release file')
  let response: Response
  for (let hops = 0; ; hops++) {
    response = await request(url.href, { redirect: 'manual', signal }).catch(() => { throw failed('no answer') })
    if (response.status < 300 || response.status >= 400) break
    await response.body?.cancel()
    const next = response.headers.get('location')
    if (!next || hops === 3 || !URL.canParse(next, url.href)) throw failed('bad redirect')
    url = new URL(next, url)
    // A renamed repository answers with another address on GitHub itself.
    if (url.protocol !== 'https:' || url.port || url.username || !(STORAGE.has(url.hostname) || isReleaseFile(url.href))) throw failed('redirect to another site')
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw failed(`HTTP ${response.status}`)
  }
  const sha256 = createHash('sha256'), sha512 = createHash('sha512')
  let size = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length
      if (size > file.size) return callback(new LauncherError('CHECKSUM_MISMATCH', { details: 'plugin file' }))
      sha256.update(chunk)
      sha512.update(chunk)
      onBytes?.(chunk.length)
      callback(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(destination, { flags: 'wx' }), { signal })
  if (size !== file.size || sha256.digest('hex') !== file.sha256) throw new LauncherError('CHECKSUM_MISMATCH', { details: 'plugin file' })
  return sha512.digest('hex')
}
