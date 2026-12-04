import { LauncherError } from '@shared/errors'
import { SUPPORTED_VERSIONS } from '@shared/versions'
import type { MinecraftVersionMeta, RawVersionManifest, VersionItem, VersionList } from '@shared/versions'
import type { Clock, Logger, VersionManifestSource } from '../ports'
import type { VersionService } from './types'

export interface CachedManifest {
  /** Epoch ms of the network fetch that produced `manifest`. */
  fetchedAt: number
  manifest: RawVersionManifest
}

/** Persistent copy of the last good manifest (`cache/version_manifest_v2.json`, adapters/xmcl/versionManifest.ts). */
export interface ManifestCache {
  read(): Promise<CachedManifest | undefined>
  write(entry: CachedManifest): Promise<void>
}

export interface VersionServiceDeps {
  source: VersionManifestSource
  cache: ManifestCache
  clock: Clock
  logger: Logger
  supported?: readonly string[]
  /** A network result younger than this is reused without a new request. */
  memoMs?: number
}

interface Loaded extends CachedManifest {
  source: 'network' | 'cache'
}

export class VersionServiceImpl implements VersionService {
  private memo: { at: number; loaded: Loaded } | undefined
  /** One manifest load serves every concurrent caller (a list and an install start used to race on the cache file). */
  private inflight: Promise<Loaded> | undefined
  private readonly supported: readonly string[]

  constructor(private readonly deps: VersionServiceDeps) {
    this.supported = deps.supported ?? SUPPORTED_VERSIONS
  }

  async list(opts: { includeUnverified: boolean }): Promise<VersionList> {
    const { manifest, source, fetchedAt } = await this.load()
    const items: VersionItem[] = manifest.versions
      .filter((v) => v.type === 'release')
      .map((v) => ({ id: v.id, releaseTime: v.releaseTime, supported: this.supported.includes(v.id), install: 'unknown' as const }))
      .filter((v) => opts.includeUnverified || v.supported)
      .sort((a, b) => Date.parse(b.releaseTime) - Date.parse(a.releaseTime))
    return { items, source, fetchedAt }
  }

  async getMeta(id: string): Promise<MinecraftVersionMeta> {
    const { manifest } = await this.load()
    const v = manifest.versions.find((x) => x.id === id)
    if (!v) throw new LauncherError('MANIFEST_UNAVAILABLE', { details: `version ${id} is not in the manifest` })
    return { id: v.id, url: v.url, sha1: v.sha1, releaseTime: v.releaseTime }
  }

  private load(): Promise<Loaded> {
    const now = this.deps.clock.now()
    if (this.memo && now - this.memo.at < (this.deps.memoMs ?? 60_000)) return Promise.resolve(this.memo.loaded)
    this.inflight ??= this.fetchOnce(now).finally(() => {
      this.inflight = undefined
    })
    return this.inflight
  }

  private async fetchOnce(now: number): Promise<Loaded> {
    const { source, cache, logger } = this.deps
    try {
      const manifest = await source.fetch()
      const entry = { fetchedAt: now, manifest }
      // A failed cache write must not turn a successful fetch into an error.
      await cache.write(entry).catch((e: unknown) => logger.warn('could not write the version manifest cache', { error: String(e) }))
      const loaded: Loaded = { ...entry, source: 'network' }
      this.memo = { at: now, loaded }
      return loaded
    } catch (e) {
      logger.warn('version manifest fetch failed; trying the cache', { error: e instanceof Error ? e.message : String(e) })
      const cached = await cache.read()
      if (cached) return { ...cached, source: 'cache' }
      throw new LauncherError('MANIFEST_UNAVAILABLE', { cause: e })
    }
  }
}
