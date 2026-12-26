import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { FileServerListCache, HttpServerListSource } from '../../src/adapters/servers/serverList'
import { ServerServiceImpl } from '../../src/core/services/ServerService'
import type { CachedServerList, ServerListCache } from '../../src/core/services/ServerService'
import type { KeyValueStore, ServerListSource, ServersDatFile } from '../../src/core/ports'
import { minecraftVersionOf, normalizeAddress, parseServerList, serverAddress } from '../../src/shared/servers'
import type { ServerList } from '../../src/shared/servers'
import { spyLogger } from '../helpers/testDeps'

const api = {
  servers: [
    { id: 'survival', name: 'MC World: Выживание', address: 'Play.MC-World.example', port: null, version: '26.3', status: 'online', players: { online: 3, max: 20 } },
    { id: 'creative', name: 'Креатив', address: 'creative.mc-world.example', port: 25570, version: null, status: 'starting', players: null },
  ],
}

describe('parseServerList (API contract)', () => {
  it('parses the documented shape; addresses are lower-cased', () => {
    expect(parseServerList(api).servers).toEqual([
      { id: 'survival', name: 'MC World: Выживание', address: 'play.mc-world.example', port: null, version: '26.3', status: 'online', players: { online: 3, max: 20 } },
      { id: 'creative', name: 'Креатив', address: 'creative.mc-world.example', port: 25570, version: null, status: 'starting', players: null },
    ])
  })

  it('accepts the live site response as returned on 2026-12-04 (underscores in exaroton hosts, versions with build numbers)', () => {
    const live = {
      servers: [
        { id: 'Cgu4IY2gkpXSEIRT', name: 'GGcraftr4r', address: 'GGcraftr4r.exaroton.me', port: null, version: '26.3 (0.20.1)', status: 'offline', players: { online: 0, max: 20 } },
        { id: 'DofuITi6yRp3OPCQ', name: 'enot-poloskunMINECRA', address: 'enot-poloskunMINECRA.exaroton.me', port: null, version: '26.3 (273)', status: 'offline', players: { online: 0, max: 99 } },
        { id: 'ob5HihYrqdICYIMH', name: 'Geyser_craft', address: 'Geyser_craft.exaroton.me', port: null, version: '26.3', status: 'offline', players: { online: 0, max: 20 } },
        { id: 'zPsnLTSwl6zlN0bQ', name: 'egorkadino', address: 'egorkadino.exaroton.me', port: null, version: '26.3', status: 'offline', players: { online: 0, max: 20 } },
      ],
    }
    const { servers } = parseServerList(live)
    expect(servers.map((s) => s.address)).toEqual(['ggcraftr4r.exaroton.me', 'enot-poloskunminecra.exaroton.me', 'geyser_craft.exaroton.me', 'egorkadino.exaroton.me'])
    expect(servers.map((s) => minecraftVersionOf(s.version))).toEqual(['26.3', '26.3', '26.3', '26.3'])
  })

  it('minecraftVersionOf finds the game version in the site text', () => {
    expect(minecraftVersionOf('26.3 (0.20.1)')).toBe('26.3')
    expect(minecraftVersionOf('1.21.1')).toBe('1.21.1')
    expect(minecraftVersionOf('Paper 1.21.4')).toBe('1.21.4')
    expect(minecraftVersionOf('Paper')).toBeNull()
    expect(minecraftVersionOf(null)).toBeNull()
  })

  it('tolerates missing optional fields and unknown statuses; extra keys are dropped', () => {
    const [s] = parseServerList({ servers: [{ id: 'a', name: 'A', address: '10.0.0.5', status: 'maintenance', extra: 1 }] }).servers
    expect(s).toEqual({ id: 'a', name: 'A', address: '10.0.0.5', port: null, version: null, status: 'unknown', players: null })
  })

  it('skips entries that are unsafe or broken, keeps the others', () => {
    const bad = [
      { id: 'x1', name: 'A', address: '--jvm-arg', port: null },
      { id: 'x1b', name: 'A', address: '-x.example', port: null },
      { id: 'x1c', name: 'A', address: 'a/b.example', port: null },
      { id: 'x2', name: 'A', address: 'host.example:25565' },
      { id: 'x3', name: 'A', address: 'host example' },
      { id: 'x4', name: 'A', address: 'host.example', port: 70000 },
      { id: 'x5', name: '\u0007\u0000', address: 'host.example' },
      { id: '', name: 'A', address: 'host.example' },
      { name: 'no id', address: 'host.example' },
      'nope',
      null,
    ]
    const { servers } = parseServerList({ servers: [...bad, api.servers[0], { ...api.servers[0], name: 'dup' }] })
    expect(servers.map((s) => s.id)).toEqual(['survival'])
  })

  it('cleans control characters and cuts long names', () => {
    const [s] = parseServerList({ servers: [{ id: 'a', name: `  Сер\nвер ${'x'.repeat(100)}`, address: 'a.example' }] }).servers
    expect(s!.name).toMatch(/^Сервер x+$/)
    expect(s!.name.length).toBe(64)
  })

  it('rejects a document without a servers array', () => {
    for (const bad of [null, 'x', {}, { servers: {} }, []]) expect(() => parseServerList(bad)).toThrow()
  })

  it('serverAddress / normalizeAddress: the default port is the same as no port', () => {
    expect(serverAddress({ address: 'a.example', port: null })).toBe('a.example')
    expect(serverAddress({ address: 'a.example', port: 25565 })).toBe('a.example')
    expect(serverAddress({ address: 'a.example', port: 25570 })).toBe('a.example:25570')
    expect(normalizeAddress('A.Example:25565')).toBe('a.example')
    expect(normalizeAddress(' a.example:1 ')).toBe('a.example:1')
    expect(normalizeAddress('a b')).toBeNull()
  })
})

describe('HttpServerListSource', () => {
  const respond = (body: string, init: ResponseInit = {}) => vi.fn(async () => new Response(body, { headers: { 'content-type': 'application/json' }, ...init })) as unknown as typeof fetch

  it('fetches and parses JSON from the URL', async () => {
    const f = respond(JSON.stringify(api))
    const list = await new HttpServerListSource('https://example.test/api', f).fetch()
    expect(list.servers).toHaveLength(2)
    expect(f).toHaveBeenCalledWith('https://example.test/api', expect.objectContaining({ headers: { accept: 'application/json' } }))
  })

  it('fails on HTTP errors, an HTML page instead of JSON, broken JSON and a network error', async () => {
    await expect(new HttpServerListSource('u', respond('{}', { status: 404 })).fetch()).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' })
    await expect(new HttpServerListSource('u', respond('<!DOCTYPE html>', { headers: { 'content-type': 'text/html' } })).fetch()).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' })
    await expect(new HttpServerListSource('u', respond('{"servers": [')).fetch()).rejects.toThrow()
    await expect(new HttpServerListSource('u', respond('{"nope": 1}')).fetch()).rejects.toThrow()
    const offline = vi.fn(async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    await expect(new HttpServerListSource('u', offline).fetch()).rejects.toThrow('fetch failed')
  })
})

describe('FileServerListCache', () => {
  it('round-trips and treats a broken file as no cache', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcwl-servers-cache-'))
    const cache = new FileServerListCache(join(dir, 'cache', 'servers.json'))
    expect(await cache.read()).toBeUndefined()
    const entry = { fetchedAt: 5, list: parseServerList(api) }
    await cache.write(entry)
    expect(await cache.read()).toEqual(entry)
    writeFileSync(join(dir, 'cache', 'servers.json'), '{broken')
    expect(await cache.read()).toBeUndefined()
  })
})

function memoryStore(): KeyValueStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  return { data, get: <T>(k: string) => data.get(k) as T | undefined, set: (k, v) => void data.set(k, v) }
}

function service(opts: { fetch?: () => Promise<ServerList>; cached?: CachedServerList } = {}) {
  const source: ServerListSource = { fetch: vi.fn(opts.fetch ?? (async () => parseServerList(api))) }
  let saved = opts.cached
  const cache: ServerListCache = { read: async () => saved, write: vi.fn(async (e: CachedServerList) => void (saved = e)) }
  const file: Pick<ServersDatFile, 'sync'> & { calls: unknown[][] } = {
    calls: [],
    sync: vi.fn(async (dir: string, wanted: readonly { ip: string }[], before: readonly string[]) => {
      file.calls.push([dir, wanted, before])
      return { managed: wanted.map((w) => w.ip), changed: true }
    }),
  }
  const store = memoryStore()
  const svc = new ServerServiceImpl({ source, cache, file, store, clock: { now: () => 1000 }, logger: spyLogger() })
  return { svc, source, cache, file, store }
}

describe('ServerService', () => {
  it('refresh: fetches, saves the list for offline starts and notifies', async () => {
    const { svc, cache } = service()
    const seen: unknown[] = []
    svc.onChange((s) => seen.push(s.loading))
    const state = await svc.refresh()
    expect(state).toMatchObject({ source: 'network', fetchedAt: 1000, loading: false, failed: false })
    expect(state.servers.map((s) => s.id)).toEqual(['survival', 'creative'])
    expect(cache.write).toHaveBeenCalledWith({ fetchedAt: 1000, list: parseServerList(api) })
    expect(seen).toEqual([true, false])
    expect(svc.find('creative')?.port).toBe(25570)
  })

  it('refresh without internet: the saved list, marked failed; nothing saved → empty and failed', async () => {
    const down = async () => { throw new Error('offline') }
    const withCache = service({ fetch: down, cached: { fetchedAt: 7, list: parseServerList(api) } })
    expect(await withCache.svc.refresh()).toMatchObject({ source: 'cache', fetchedAt: 7, failed: true, loading: false })
    expect(withCache.svc.state().servers).toHaveLength(2)
    const nothing = service({ fetch: down })
    expect(await nothing.svc.refresh()).toEqual({ servers: [], source: null, fetchedAt: null, loading: false, failed: true })
  })

  it('a failed refresh after a good one keeps the good list', async () => {
    let up = true
    const { svc } = service({ fetch: async () => { if (!up) throw new Error('x'); return parseServerList(api) } })
    await svc.refresh()
    up = false
    expect(await svc.refresh()).toMatchObject({ source: 'network', failed: true })
    expect(svc.state().servers).toHaveLength(2)
  })

  it('concurrent refreshes share one request', async () => {
    const { svc, source } = service()
    await Promise.all([svc.refresh(), svc.refresh(), svc.refresh()])
    expect(source.fetch).toHaveBeenCalledTimes(1)
  })

  it('syncGameDir writes the list with addresses and remembers what it manages per game folder', async () => {
    const { svc, file, store } = service()
    await svc.refresh()
    await svc.syncGameDir('/g1')
    expect(file.calls[0]).toEqual(['/g1', [{ name: 'MC World: Выживание', ip: 'play.mc-world.example' }, { name: 'Креатив', ip: 'creative.mc-world.example:25570' }], []])
    await svc.syncGameDir('/g1')
    expect(file.calls[1]![2]).toEqual(['play.mc-world.example', 'creative.mc-world.example:25570'])
    await svc.syncGameDir('/g2')
    expect(file.calls[2]![2]).toEqual([])
    expect(Object.keys(store.data.get('managedServers') as object)).toEqual(['/g1', '/g2'])
  })

  it('syncGameDir uses the saved list before any refresh, and leaves servers.dat alone with no list at all', async () => {
    const cached = service({ cached: { fetchedAt: 7, list: parseServerList(api) } })
    await cached.svc.syncGameDir('/g')
    expect(cached.file.calls).toHaveLength(1)
    const none = service({ fetch: async () => { throw new Error('offline') } })
    await none.svc.refresh()
    await none.svc.syncGameDir('/g')
    expect(none.file.calls).toHaveLength(0)
  })
})
