import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FileManifestCache, HttpVersionManifestSource, createJavaRequirementFetcher, parseVersionManifest } from '../../src/adapters/xmcl/versionManifest'
import { VersionServiceImpl } from '../../src/core/services/VersionService'
import type { CachedManifest, ManifestCache } from '../../src/core/services/VersionService'
import { createHash } from 'node:crypto'
import { LauncherError } from '../../src/shared/errors'
import type { RawVersionManifest } from '../../src/shared/versions'
import { spyLogger } from '../helpers/testDeps'

const fixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/version_manifest_v2.json'), 'utf8')) as RawVersionManifest

class MemCache implements ManifestCache {
  constructor(public entry?: CachedManifest) {}
  async read() { return this.entry }
  async write(e: CachedManifest) { this.entry = e }
}
function make(opts: { fetch?: () => Promise<RawVersionManifest>; cache?: MemCache; now?: () => number } = {}) {
  const cache = opts.cache ?? new MemCache()
  let calls = 0
  const source = { fetch: async () => { calls++; return (opts.fetch ?? (async () => fixture))() } }
  const svc = new VersionServiceImpl({ source, cache, clock: { now: opts.now ?? (() => 1_000_000) }, logger: spyLogger(), memoMs: 0 })
  return { svc, cache, calls: () => calls }
}
const offline = async (): Promise<RawVersionManifest> => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) }

describe('VersionService.list', () => {
  it('excludes snapshots; default list is only the supported 26.4, 26.3 and 1.21.1', async () => {
    const { items, source } = await make().svc.list({ includeUnverified: false })
    expect(items.map((i) => i.id)).toEqual(['26.4', '26.3', '1.21.1'])
    expect(items[0]).toMatchObject({ supported: true, install: 'unknown' })
    expect(source).toBe('network')
  })

  it('with includeUnverified lists all releases newest first; only 26.4, 26.3 and 1.21.1 are supported', async () => {
    const { items } = await make().svc.list({ includeUnverified: true })
    expect(items.map((i) => i.id)).toEqual(['26.4', '26.3', '26.2', '26.1.2', '26.1.1', '26.1', '1.21.1', '1.20.4', '1.16.5'])
    expect(items.some((i) => i.id.includes('pre') || i.id.includes('snapshot') || i.id.includes('rc'))).toBe(false)
    expect(items.filter((i) => i.supported).map((i) => i.id)).toEqual(['26.4', '26.3', '1.21.1'])
  })

  it('network failure with a cache returns the cached copy (source cache, original fetchedAt)', async () => {
    const cache = new MemCache({ fetchedAt: 42, manifest: fixture })
    const res = await make({ fetch: offline, cache }).svc.list({ includeUnverified: false })
    expect(res).toMatchObject({ source: 'cache', fetchedAt: 42 })
    expect(res.items.map((i) => i.id)).toEqual(['26.4', '26.3', '1.21.1'])
  })

  it('network failure without a cache → MANIFEST_UNAVAILABLE', async () => {
    await expect(make({ fetch: offline }).svc.list({ includeUnverified: false })).rejects.toMatchObject({ code: 'MANIFEST_UNAVAILABLE' })
  })

  it('a successful fetch writes the cache; a failing cache write does not fail the list', async () => {
    const { svc, cache } = make({ now: () => 777 })
    await svc.list({ includeUnverified: false })
    expect(cache.entry).toMatchObject({ fetchedAt: 777 })
    const broken: ManifestCache = { read: async () => undefined, write: async () => { throw new Error('disk full') } }
    const s2 = new VersionServiceImpl({ source: { fetch: async () => fixture }, cache: broken, clock: { now: () => 1 }, logger: spyLogger(), memoMs: 0 })
    await expect(s2.list({ includeUnverified: false })).resolves.toMatchObject({ source: 'network' })
  })

  it('reuses a fresh network result within the memo window', async () => {
    let t = 0
    const cache = new MemCache()
    let n = 0
    const svc = new VersionServiceImpl({ source: { fetch: async () => { n++; return fixture } }, cache, clock: { now: () => t }, logger: spyLogger(), memoMs: 60_000 })
    await svc.list({ includeUnverified: false })
    t = 30_000
    await svc.list({ includeUnverified: true })
    expect(n).toBe(1)
    t = 61_000
    await svc.list({ includeUnverified: false })
    expect(n).toBe(2)
  })
})

describe('VersionService concurrency', () => {
  it('concurrent callers share one fetch and one cache write', async () => {
    let fetches = 0
    let writes = 0
    const cache: ManifestCache = { read: async () => undefined, write: async () => { writes++ } }
    const svc = new VersionServiceImpl({
      source: { fetch: async () => { fetches++; await new Promise((r) => setTimeout(r, 20)); return fixture } },
      cache, clock: { now: () => 1 }, logger: spyLogger(), memoMs: 0,
    })
    const [a, b, c] = await Promise.all([svc.list({ includeUnverified: false }), svc.list({ includeUnverified: true }), svc.getMeta('1.21.1')])
    expect(fetches).toBe(1)
    expect(writes).toBe(1)
    expect(a.items).toHaveLength(3)
    expect(b.items.length).toBeGreaterThan(1)
    expect(c.id).toBe('1.21.1')
  })

  it('a failed shared load is not cached: the next call tries again', async () => {
    let n = 0
    const svc = new VersionServiceImpl({
      source: { fetch: async () => { if (++n === 1) throw new Error('boom'); return fixture } },
      cache: new MemCache(), clock: { now: () => 1 }, logger: spyLogger(), memoMs: 0,
    })
    await expect(svc.list({ includeUnverified: false })).rejects.toMatchObject({ code: 'MANIFEST_UNAVAILABLE' })
    await expect(svc.list({ includeUnverified: false })).resolves.toMatchObject({ source: 'network' })
  })
})

describe('VersionService.getMeta', () => {
  it('returns url and 40-char sha1 of 1.21.1', async () => {
    const meta = await make().svc.getMeta('1.21.1')
    expect(meta.sha1).toMatch(/^[0-9a-f]{40}$/)
    expect(meta.url).toBe('https://piston-meta.mojang.com/v1/packages/c2edce3f2e7ea75b0bb0cdf778c6876aa00f2b14/1.21.1.json')
  })
  it('works from the cache when offline and rejects unknown ids', async () => {
    const cache = new MemCache({ fetchedAt: 1, manifest: fixture })
    const { svc } = make({ fetch: offline, cache })
    await expect(svc.getMeta('1.21.1')).resolves.toMatchObject({ id: '1.21.1' })
    await expect(svc.getMeta('9.9.9')).rejects.toBeInstanceOf(LauncherError)
  })
})

describe('manifest parsing, source and file cache', () => {
  it('parseVersionManifest skips invalid entries and rejects documents without versions', () => {
    const doc = { latest: { release: '1', snapshot: '2' }, versions: [fixture.versions[0], { id: 'bad' }, 5] }
    expect(parseVersionManifest(doc).versions).toHaveLength(1)
    expect(() => parseVersionManifest({ versions: [{ id: 'bad' }] })).toThrow()
    expect(() => parseVersionManifest('<html>')).toThrow()
    expect(() => parseVersionManifest(null)).toThrow()
  })

  it('malformed JSON from the network does not overwrite a good cache and the cache is served', async () => {
    const good: CachedManifest = { fetchedAt: 5, manifest: fixture }
    const cache = new MemCache(good)
    const source = new HttpVersionManifestSource('https://x.invalid/m.json', (async () => new Response('<html>not json</html>', { status: 200 })) as typeof fetch)
    const svc = new VersionServiceImpl({ source, cache, clock: { now: () => 99 }, logger: spyLogger(), memoMs: 0 })
    expect(await svc.list({ includeUnverified: false })).toMatchObject({ source: 'cache', fetchedAt: 5 })
    expect(cache.entry).toBe(good)
  })

  it('HTTP errors map to DOWNLOAD_FAILED inside the source', async () => {
    const source = new HttpVersionManifestSource('https://x.invalid/m.json', (async () => new Response('', { status: 503 })) as typeof fetch)
    await expect(source.fetch()).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' })
  })

  it('FileManifestCache survives many concurrent writers and the file stays readable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcwl-cache-'))
    const cache = new FileManifestCache(join(dir, 'cache', 'version_manifest_v2.json'))
    await Promise.all(Array.from({ length: 12 }, (_v, i) => cache.write({ fetchedAt: i, manifest: fixture })))
    const read = await cache.read()
    expect(read?.manifest.versions.length).toBe(fixture.versions.length)
    const { readdirSync } = await import('node:fs')
    expect(readdirSync(join(dir, 'cache')).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('FileManifestCache round-trips and ignores a corrupt file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcwl-cache-'))
    const cache = new FileManifestCache(join(dir, 'cache', 'version_manifest_v2.json'))
    expect(await cache.read()).toBeUndefined()
    await cache.write({ fetchedAt: 12, manifest: fixture })
    expect((await cache.read())?.fetchedAt).toBe(12)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'cache', 'version_manifest_v2.json'), '{oops')
    expect(await cache.read()).toBeUndefined()
  })
})

describe('createJavaRequirementFetcher (review finding 10)', () => {
  const sha = (b: string) => createHash('sha1').update(b).digest('hex')
  const body = JSON.stringify({ id: '1.20.4', javaVersion: { component: 'java-runtime-gamma', majorVersion: 17 } })
  const meta = (b: string) => async (id: string) => ({ id, url: `https://x.invalid/${id}.json`, sha1: sha(b), releaseTime: 't' })
  const resp = (b: string, status = 200) => (async () => new Response(b, { status })) as unknown as typeof fetch

  it('reads component and major from the verified version JSON and caches it', async () => {
    let calls = 0
    const f = createJavaRequirementFetcher(meta(body), (async () => { calls++; return new Response(body) }) as unknown as typeof fetch)
    expect(await f('1.20.4')).toEqual({ component: 'java-runtime-gamma', major: 17 })
    await f('1.20.4')
    expect(calls).toBe(1)
  })
  it('refuses a JSON whose SHA-1 differs from the manifest', async () => {
    const f = createJavaRequirementFetcher(meta('something else'), resp(body))
    await expect(f('1.20.4')).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })
  })
  it('versions without javaVersion run on the legacy Java 8', async () => {
    const old = JSON.stringify({ id: '1.12.2' })
    expect(await createJavaRequirementFetcher(meta(old), resp(old))('1.12.2')).toEqual({ component: 'jre-legacy', major: 8 })
  })
  it('HTTP errors map to DOWNLOAD_FAILED', async () => {
    await expect(createJavaRequirementFetcher(meta(body), resp('', 503))('1.20.4')).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' })
  })
})
