import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { LauncherError } from '@shared/errors'
import { rawVersionEntrySchema } from '@shared/versions'
import type { RawVersionManifest } from '@shared/versions'
import type { VersionManifestSource } from '@core/ports'
import type { CachedManifest, ManifestCache } from '@core/services/VersionService'
import type { JavaRequirement } from '@shared/java'
import type { MinecraftVersionMeta } from '@shared/versions'

export const VERSION_MANIFEST_V2_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
export const MANIFEST_TIMEOUT_MS = 10_000

/**
 * Validate a manifest document. Entries that do not match the schema are skipped (one odd historical entry
 * must not make every version unavailable); a document without a usable `versions` list is rejected.
 */
export function parseVersionManifest(json: unknown): RawVersionManifest {
  const doc = json as { latest?: { release?: unknown; snapshot?: unknown }; versions?: unknown } | null
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.versions)) throw new Error('version manifest has no versions array')
  const versions = doc.versions.flatMap((v) => {
    const r = rawVersionEntrySchema.safeParse(v)
    return r.success ? [r.data] : []
  })
  if (versions.length === 0) throw new Error('version manifest has no valid versions')
  const latest = { release: String(doc.latest?.release ?? ''), snapshot: String(doc.latest?.snapshot ?? '') }
  return { latest, versions }
}

/** Mojang's version_manifest_v2.json over `fetch` (undici in Node/Electron main), 10 s timeout. */
export class HttpVersionManifestSource implements VersionManifestSource {
  constructor(private readonly url: string = VERSION_MANIFEST_V2_URL, private readonly fetchImpl: typeof fetch = fetch) {}

  async fetch(signal?: AbortSignal): Promise<RawVersionManifest> {
    const timeout = AbortSignal.timeout(MANIFEST_TIMEOUT_MS)
    const res = await this.fetchImpl(this.url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    if (!res.ok) throw new LauncherError('DOWNLOAD_FAILED', { details: `HTTP ${res.status} from ${this.url}` })
    return parseVersionManifest(await res.json())
  }
}

/** `cache/version_manifest_v2.json` holding `{ fetchedAt, manifest }`; written atomically. */
export class FileManifestCache implements ManifestCache {
  private pendingWrite = Promise.resolve()

  constructor(private readonly file: string) {}

  async read(): Promise<CachedManifest | undefined> {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as { fetchedAt?: unknown; manifest?: unknown }
      if (typeof parsed.fetchedAt !== 'number') return undefined
      return { fetchedAt: parsed.fetchedAt, manifest: parseVersionManifest(parsed.manifest) }
    } catch {
      return undefined
    }
  }

  write(entry: CachedManifest): Promise<void> {
    // Windows can reject concurrent replacements of the same destination.
    const write = this.pendingWrite.then(() => this.replace(entry))
    this.pendingWrite = write.catch(() => undefined)
    return write
  }

  private async replace(entry: CachedManifest): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    // Unique per write: two writers must never share a temp file (one would rename it away from under the other).
    const tmp = `${this.file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await writeFile(tmp, JSON.stringify(entry))
      await rename(tmp, this.file)
    } finally {
      await rm(tmp, { force: true }).catch(() => undefined)
    }
  }
}

/**
 * The Java a Minecraft version needs, read from its official version JSON: downloaded from the URL in the manifest and accepted only
 * if its SHA-1 equals the manifest's. Versions older than 1.17 have no `javaVersion` and run on Mojang's legacy Java 8.
 */
export function createJavaRequirementFetcher(getMeta: (id: string) => Promise<MinecraftVersionMeta>, fetchImpl: typeof fetch = fetch) {
  const cache = new Map<string, JavaRequirement>()
  return async (versionId: string): Promise<JavaRequirement> => {
    const hit = cache.get(versionId)
    if (hit) return hit
    const meta = await getMeta(versionId)
    const res = await fetchImpl(meta.url, { signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS) })
    if (!res.ok) throw new LauncherError('DOWNLOAD_FAILED', { details: `HTTP ${res.status} from ${meta.url}` })
    const body = Buffer.from(await res.arrayBuffer())
    if (createHash('sha1').update(body).digest('hex') !== meta.sha1) throw new LauncherError('CHECKSUM_MISMATCH', { details: `version JSON of ${versionId} does not match the manifest` })
    const json = JSON.parse(body.toString('utf8')) as { javaVersion?: { component?: unknown; majorVersion?: unknown } }
    const jv = json.javaVersion
    const req: JavaRequirement =
      typeof jv?.component === 'string' && typeof jv.majorVersion === 'number' ? { component: jv.component, major: jv.majorVersion } : { component: 'jre-legacy', major: 8 }
    cache.set(versionId, req)
    return req
  }
}
