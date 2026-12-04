import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { UpdateEntry } from './UpdateService'
import { safeFetch } from './net'

const DOWNLOAD_TIMEOUT_MS = 30 * 60_000

export async function downloadVerified(entry: UpdateEntry, file: string, onProgress: (p: number) => void, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<void> {
  const res = await safeFetch(entry.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]) }, fetchImpl)
  if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`)
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > entry.size) throw new Error('the download is larger than announced')
  const hash = createHash('sha512')
  const sha256 = entry.sha256 ? createHash('sha256') : undefined
  let received = 0
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      received += chunk.length
      if (received > entry.size) return cb(new Error('the download is larger than announced'))
      hash.update(chunk)
      sha256?.update(chunk)
      onProgress((received / entry.size) * 100)
      cb(null, chunk)
    },
  })
  // The caller owns staging and cleanup. Pipeline closes both ends on failure, including when the disk is full.
  await pipeline(Readable.fromWeb(res.body as never), meter, createWriteStream(file, { flags: 'wx' }), { signal })
  if (received !== entry.size) throw new Error(`size mismatch: got ${received}, expected ${entry.size}`)
  if (sha256 && sha256.digest('hex') !== entry.sha256) throw new Error('SHA-256 mismatch')
  if (hash.digest('base64') !== entry.sha512) throw new Error('SHA-512 mismatch')
}
