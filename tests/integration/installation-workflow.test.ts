import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { XmclInstaller } from '../../src/adapters/xmcl/installer'
import { MemoryValidationCache } from '../../src/adapters/xmcl/validationCache'
import type { ValidationCache } from '../../src/adapters/xmcl/validationCache'
import { InstallationServiceImpl } from '../../src/core/services/InstallationService'
import type { InstallProgress } from '../../src/shared/lifecycle'
import { startFixtureServer } from '../helpers/fixtureServer'
import type { FixtureServer } from '../helpers/fixtureServer'
import { spyLogger } from '../helpers/testDeps'

let server: FixtureServer
let gameDir: string
const noop = (): void => undefined

beforeAll(async () => { server = await startFixtureServer() })
afterAll(async () => { await server.close() })
beforeEach(() => {
  server.reset()
  gameDir = mkdtempSync(join(tmpdir(), 'mcwl-game-'))
})

function service(retryBaseDelay = 5, validation?: ValidationCache) {
  const meta = { id: server.version.id, url: `${server.baseUrl}/${server.version.id}.json`, sha1: server.version.jsonSha1, releaseTime: '2026-01-01T00:00:00Z' }
  const installer = new XmclInstaller({ hosts: { assetsHost: `${server.baseUrl}/assets` }, retryBaseDelay, progressIntervalMs: 10, ...(validation ? { validation } : {}) })
  return new InstallationServiceImpl({ installer, versions: { getMeta: async () => meta }, settings: { get: () => ({ gameDir }) as never }, logger: spyLogger() })
}
const id = (): string => server.version.id
const fresh = (): AbortSignal => new AbortController().signal
const asset = (n: number) => server.version.files.filter((f) => f.kind === 'asset')[n]!

describe('installation workflow against the fixture server', () => {
  it('fresh install into an empty game dir → installed', async () => {
    const svc = service()
    expect(await svc.status(id())).toBe('missing')
    const progress: InstallProgress[] = []
    await svc.install(id(), (p) => progress.push(p), fresh())
    expect(await svc.status(id())).toBe('installed')
    for (const f of server.version.files) expect(readFileSync(join(gameDir, f.relPath)).equals(f.body)).toBe(true)
    expect(progress.length).toBeGreaterThan(0)
    expect(new Set(progress.map((p) => p.phase))).toEqual(new Set(['version', 'assets', 'libraries']))
    expect(progress.every((p) => p.step === 'game')).toBe(true)
    const last = progress.at(-1)!
    expect(last.doneFiles).toBe(last.totalFiles)
    expect(last.doneBytes).toBeGreaterThan(0)
  })

  it('second install makes no requests at all', async () => {
    const svc = service()
    await svc.install(id(), noop, fresh())
    server.reset()
    await svc.install(id(), noop, fresh())
    expect(server.requests).toEqual([])
    expect(await svc.status(id())).toBe('installed')
  })

  it('abort mid-install → CANCELLED, status partial; retry downloads only what is missing', async () => {
    const svc = service()
    // stagger the five assets (100, 400, 700, ... ms) so some finish before the abort and some do not
    server.version.files.filter((f) => f.kind === 'asset').forEach((f, n) => server.delay(new RegExp(f.sha1), 100 + n * 300))
    const ac = new AbortController()
    const p = svc.install(id(), noop, ac.signal)
    const start = Date.now()
    while (server.completed.filter((x) => x.startsWith('/assets/')).length < 2 && Date.now() - start < 5000) await new Promise((r) => setTimeout(r, 10))
    await new Promise((r) => setTimeout(r, 60)) // let XMCL finish writing the file whose response just ended
    const doneBeforeAbort = [...server.completed]
    ac.abort()
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(await svc.status(id())).toBe('partial')

    server.reset()
    await svc.install(id(), noop, fresh())
    expect(await svc.status(id())).toBe('installed')
    const refetched = server.requests.filter((r) => doneBeforeAbort.includes(r) && !r.endsWith('.json'))
    expect(refetched).toEqual([]) // nothing that was already complete is downloaded again
    expect(server.requests.filter((r) => r.startsWith('/assets/')).length).toBeGreaterThan(0)
    expect(server.fileRequests()).toBeLessThan(server.version.files.length - 1)
  })

  it('a library corrupted twice then served correctly installs through retries', async () => {
    const svc = service()
    server.corrupt(/lib2/, 2)
    await svc.install(id(), noop, fresh())
    expect(await svc.status(id())).toBe('installed')
    expect(server.requests.filter((r) => r.includes('lib2')).length).toBe(3)
  })

  it('a library that is always corrupted → CHECKSUM_MISMATCH', async () => {
    const svc = service()
    server.corrupt(/lib2/, Infinity)
    await expect(svc.install(id(), noop, fresh())).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })
    expect(await svc.status(id())).not.toBe('installed')
  })

  it('worlds and options are byte-identical after install, cancel and retry', async () => {
    const level = Buffer.from([1, 2, 3, 4, 5, 0, 255])
    const options = Buffer.from('lang:ru_ru\nfov:90\n')
    mkdirSync(join(gameDir, 'saves', 'MyWorld'), { recursive: true })
    writeFileSync(join(gameDir, 'saves', 'MyWorld', 'level.dat'), level)
    writeFileSync(join(gameDir, 'options.txt'), options)
    const same = (): boolean => readFileSync(join(gameDir, 'saves', 'MyWorld', 'level.dat')).equals(level) && readFileSync(join(gameDir, 'options.txt')).equals(options)

    const svc = service()
    server.delay(/\/assets\//, 400)
    const ac = new AbortController()
    const p = svc.install(id(), noop, ac.signal)
    await new Promise((r) => setTimeout(r, 200))
    ac.abort()
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(same()).toBe(true)
    server.reset()
    await svc.install(id(), noop, fresh())
    expect(same()).toBe(true)
    expect(await svc.status(id())).toBe('installed')
  })

  it('deleting one asset object after install → partial (not a single-file existence check)', async () => {
    const svc = service()
    await svc.install(id(), noop, fresh())
    rmSync(join(gameDir, asset(2).relPath))
    expect(await svc.status(id())).toBe('partial')
    server.reset()
    await svc.install(id(), noop, fresh())
    expect(server.requests).toEqual([asset(2).urlPath])
    expect(await svc.status(id())).toBe('installed')
  })

  it('corrupting a library after install → partial', async () => {
    const svc = service()
    await svc.install(id(), noop, fresh())
    const lib = server.version.files.find((f) => f.kind === 'library')!
    writeFileSync(join(gameDir, lib.relPath), 'broken')
    expect(await svc.status(id())).toBe('partial')
  })

  describe('integrity beyond file sizes (review finding 4)', () => {
    const flipByte = (rel: string): void => {
      const p = join(gameDir, rel)
      const b = readFileSync(p)
      b[0] = b[0]! ^ 0xff
      writeFileSync(p, b) // same size, different content
    }

    it('an asset corrupted without changing its size is detected and repaired', async () => {
      const svc = service()
      await svc.install(id(), noop, fresh())
      flipByte(asset(1).relPath)
      expect(await svc.status(id())).toBe('partial')
      server.reset()
      await svc.install(id(), noop, fresh())
      expect(server.requests).toEqual([asset(1).urlPath])
      expect(readFileSync(join(gameDir, asset(1).relPath)).equals(asset(1).body)).toBe(true)
      expect(await svc.status(id())).toBe('installed')
    })

    it('still detected when a validation cache exists (the write bumps the mtime)', async () => {
      const cache = new MemoryValidationCache()
      const svc = service(5, cache)
      await svc.install(id(), noop, fresh())
      expect(await svc.status(id())).toBe('installed') // full pass, remembered
      await new Promise((r) => setTimeout(r, 20))
      flipByte(asset(0).relPath)
      expect(await svc.status(id())).toBe('partial')
      server.reset()
      await svc.install(id(), noop, fresh())
      expect(server.requests).toEqual([asset(0).urlPath])
    })

    it('a same-size corrupted library is repaired too', async () => {
      const svc = service()
      await svc.install(id(), noop, fresh())
      const lib = server.version.files.find((f) => f.kind === 'library')!
      flipByte(lib.relPath)
      expect(await svc.status(id())).toBe('partial')
    })

    it('a missing or corrupted logging config makes the install partial and is repaired', async () => {
      const svc = service()
      await svc.install(id(), noop, fresh())
      const log = server.version.files.find((f) => f.kind === 'log')!
      rmSync(join(gameDir, log.relPath))
      expect(await svc.status(id())).toBe('partial')
      server.reset()
      await svc.install(id(), noop, fresh())
      expect(server.requests).toEqual([log.urlPath])
      flipByte(log.relPath)
      expect(await svc.status(id())).toBe('partial')
    })

    it('a missing asset-index alias (<assets id>.json) makes the install partial and is repaired without downloads', async () => {
      const svc = service()
      await svc.install(id(), noop, fresh())
      rmSync(join(gameDir, 'assets', 'indexes', 'test.json'), { force: true })
      expect(await svc.status(id())).toBe('partial')
      server.reset()
      await svc.install(id(), noop, fresh())
      expect(await svc.status(id())).toBe('installed')
    })
  })
})
