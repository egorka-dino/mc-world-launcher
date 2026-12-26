import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { LauncherError } from '@shared/errors'
import type { HostedFeature, HostedType } from '@shared/friends'
import type { MinecraftVersionMeta } from '@shared/versions'
import { ensurePaperServer } from './paperServer'

/**
 * Fabric's official server launcher JAR (meta.fabricmc.net `/v2/versions/loader/<game>/<loader>/<installer>/server/jar`),
 * pinned by SHA-256 for each hosted version; loader 0.20.1 matches the client profile (skinPins), installer 1.1.2 (stable).
 * On first start it fetches Fabric's libraries from maven.fabricmc.net itself and uses our verified server.jar.
 */
export const FABRIC_SERVER_PINS: Readonly<Record<string, { url: string; sha256: string; size: number }>> = {
  '26.4': { url: 'https://meta.fabricmc.net/v2/versions/loader/26.4/0.20.1/1.1.2/server/jar', sha256: 'c77571c34e23b273e7e974826b001ab6452feb9077f5b70db947ded06438e8f0', size: 181838 },
  '26.3': { url: 'https://meta.fabricmc.net/v2/versions/loader/26.3/0.20.1/1.1.2/server/jar', sha256: '70446947655b4f8f286aba896aa4c19a255e8ca8a730636ef2a6017ae4415d95', size: 181838 },
  '1.21.1': { url: 'https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.20.1/1.1.2/server/jar', sha256: '7638dc69ef2cecb27d1cff1a1b0a6e2c3ced7ece0000d584039a3f4e1386123c', size: 181840 },
}

export const VANILLA_JAR = 'server.jar'
export const FABRIC_JAR = 'fabric-server-launch.jar'

export async function hashFile(path: string, algo: 'sha1' | 'sha256' | 'sha512'): Promise<string | null> {
  try {
    const hash = createHash(algo)
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
    return hash.digest('hex')
  } catch {
    return null
  }
}

/** Download to `<dest>.part`, check size and hash, then move into place. A matching file already there is kept. */
export async function download(url: string, dest: string, expected: { algo: 'sha1' | 'sha256' | 'sha512'; hash: string; size?: number }, onProgress: (done: number, total: number) => void, signal: AbortSignal, fetchImpl: typeof fetch): Promise<void> {
  if ((await hashFile(dest, expected.algo)) === expected.hash) return
  await mkdir(dirname(dest), { recursive: true })
  let res: Response
  try {
    res = await fetchImpl(url, { signal })
  } catch (e) {
    if (signal.aborted) throw new LauncherError('CANCELLED')
    throw new LauncherError('NETWORK_OFFLINE', { cause: e, details: `could not reach ${new URL(url).host}` })
  }
  if (!res.ok || !res.body) throw new LauncherError('DOWNLOAD_FAILED', { details: `HTTP ${res.status} from ${url}` })
  const total = expected.size ?? Number(res.headers.get('content-length') ?? 0)
  const hash = createHash(expected.algo)
  const chunks: Uint8Array[] = []
  let done = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    hash.update(chunk)
    chunks.push(chunk)
    done += chunk.length
    if (expected.size !== undefined && done > expected.size) throw new LauncherError('CHECKSUM_MISMATCH', { details: `${url} is larger than ${expected.size} bytes` })
    onProgress(done, total)
  }
  if (expected.size !== undefined && done !== expected.size) throw new LauncherError('CHECKSUM_MISMATCH', { details: `${url}: ${done} bytes, expected ${expected.size}` })
  if (hash.digest('hex') !== expected.hash) throw new LauncherError('CHECKSUM_MISMATCH', { details: `${url} does not match its ${expected.algo}` })
  const part = `${dest}.part`
  await writeFile(part, Buffer.concat(chunks))
  await rename(part, dest)
}

export interface ServerJarDeps {
  getMeta(versionId: string): Promise<MinecraftVersionMeta>
  fetch?: typeof fetch
}

/**
 * Puts the server JAR(s) for a version and type into `dir` and returns the JAR to run. Vanilla: Mojang's `downloads.server`
 * checked against the SHA-1 in the version JSON, which is itself checked against the manifest. Fabric: the same server.jar
 * plus the pinned Fabric launcher. Paper: its pinned build, which fetches and checks Mojang's server itself.
 */
export async function ensureServerJar(deps: ServerJarDeps, dir: string, versionId: string, type: HostedType, features: readonly HostedFeature[], onProgress: (fraction: number) => void, signal: AbortSignal, running = false): Promise<string> {
  const fetchImpl = deps.fetch ?? fetch
  const mobs = features.includes('mobs')
  if (type === 'paper' || mobs) return ensurePaperServer(dir, versionId, mobs, onProgress, signal, fetchImpl, running)
  const meta = await deps.getMeta(versionId)
  let res: Response
  try {
    res = await fetchImpl(meta.url, { signal })
  } catch (e) {
    if (signal.aborted) throw new LauncherError('CANCELLED')
    throw new LauncherError('NETWORK_OFFLINE', { cause: e })
  }
  if (!res.ok) throw new LauncherError('DOWNLOAD_FAILED', { details: `HTTP ${res.status} from ${meta.url}` })
  const body = Buffer.from(await res.arrayBuffer())
  if (createHash('sha1').update(body).digest('hex') !== meta.sha1) throw new LauncherError('CHECKSUM_MISMATCH', { details: `version JSON of ${versionId}` })
  const server = (JSON.parse(body.toString('utf8')) as { downloads?: { server?: { url?: unknown; sha1?: unknown; size?: unknown } } }).downloads?.server
  if (!server || typeof server.url !== 'string' || typeof server.sha1 !== 'string' || typeof server.size !== 'number' || !server.url.startsWith('https://')) {
    throw new LauncherError('DOWNLOAD_FAILED', { details: `${versionId} has no server download` })
  }
  const fabric = type === 'fabric' ? FABRIC_SERVER_PINS[versionId] : undefined
  if (type === 'fabric' && !fabric) throw new LauncherError('INVALID_INPUT', { details: `no pinned Fabric server for ${versionId}` })
  const serverSize = server.size
  const totalBytes = serverSize + (fabric?.size ?? 0)
  await download(server.url, join(dir, VANILLA_JAR), { algo: 'sha1', hash: server.sha1, size: server.size }, (done) => onProgress(done / totalBytes), signal, fetchImpl)
  if (!fabric) return VANILLA_JAR
  await download(fabric.url, join(dir, FABRIC_JAR), { algo: 'sha256', hash: fabric.sha256, size: fabric.size }, (done) => onProgress((serverSize + done) / totalBytes), signal, fetchImpl)
  await writeFile(join(dir, 'fabric-server-launcher.properties'), `serverJar=${VANILLA_JAR}\n`)
  return FABRIC_JAR
}

export async function removeDir(dir: string): Promise<void> {
  if ((await stat(dir).catch(() => null))?.isDirectory()) await rm(dir, { recursive: true, force: true })
}
