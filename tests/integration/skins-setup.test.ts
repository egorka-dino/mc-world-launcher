import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Version } from '@xmcl/core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { FileSkinFiles, xmclDownloader } from '../../src/adapters/skins/fileSkinFiles'
import { SkinService } from '../../src/core/services/SkinService'
import { SKIN_PINS } from '../../src/shared/skins'
import type { KeyValueStore } from '../../src/core/ports'
import type { SkinPins } from '../../src/shared/skins'
import { spyLogger } from '../helpers/testDeps'

const sha = (alg: string, b: Buffer) => createHash(alg).update(b).digest('hex')
const bodies = new Map<string, Buffer>([
  ['/maven/net/fabricmc/fabric-loader/9.9/fabric-loader-9.9.jar', Buffer.from('fabric loader bytes')],
  ['/maven/org/ow2/asm/asm/1.0/asm-1.0.jar', Buffer.from('asm bytes')],
  ['/cdn/CustomSkinLoader_Universal-15.1.jar', Buffer.from('custom skin loader bytes')],
])
let server: Server
let base: string
let requests: string[] = []
let failing = new Set<string>()
let pins: SkinPins
let gameDir: string
let store: KeyValueStore & { data: Map<string, unknown> }

function pinned(path: string) {
  const b = bodies.get(path)!
  return { url: `${base}${path}`, size: b.length, sha1: sha('sha1', b), sha256: sha('sha256', b) }
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? '/'
    requests.push(path)
    const body = bodies.get(path)
    if (!body || failing.has(path)) {
      res.statusCode = 404
      res.end()
      return
    }
    res.end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  pins = {
    fabricLoader: '9.9',
    customSkinLoader: { version: '15.1', fileName: 'CustomSkinLoader_Universal-15.1.jar', ...pinned('/cdn/CustomSkinLoader_Universal-15.1.jar') },
    libraries: {
      'net.fabricmc:fabric-loader:9.9': { name: 'net.fabricmc:fabric-loader:9.9', path: 'net/fabricmc/fabric-loader/9.9/fabric-loader-9.9.jar', ...pinned('/maven/net/fabricmc/fabric-loader/9.9/fabric-loader-9.9.jar') },
      'org.ow2.asm:asm:1.0': { name: 'org.ow2.asm:asm:1.0', path: 'org/ow2/asm/asm/1.0/asm-1.0.jar', ...pinned('/maven/org/ow2/asm/asm/1.0/asm-1.0.jar') },
    },
    profiles: {
      'test-1.0': { id: 'fabric-loader-9.9-test-1.0', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient', jvm: ['-DFabricMcEmu= net.minecraft.client.main.Main '], game: [], libraries: ['org.ow2.asm:asm:1.0', 'net.fabricmc:fabric-loader:9.9'] },
    },
  }
})
afterAll(async () => { await new Promise((r) => server.close(r)) })

beforeEach(() => {
  requests = []
  failing = new Set()
  gameDir = mkdtempSync(join(tmpdir(), 'mcwl-skins-'))
  const data = new Map<string, unknown>()
  store = { data, get: <T,>(k: string) => data.get(k) as T, set: (k, v) => void data.set(k, v) }
  // A vanilla version the Fabric profile inherits from.
  mkdirSync(join(gameDir, 'versions', 'test-1.0'), { recursive: true })
  writeFileSync(join(gameDir, 'versions', 'test-1.0', 'test-1.0.json'), JSON.stringify({
    id: 'test-1.0', type: 'release', mainClass: 'net.minecraft.client.main.Main', assets: 'test', assetIndex: { id: 'test', sha1: 'a'.repeat(40), size: 1, totalSize: 1, url: 'https://example.invalid/i.json' },
    downloads: { client: { sha1: 'b'.repeat(40), size: 1, url: 'https://example.invalid/c.jar' } }, libraries: [], arguments: { game: [], jvm: [] }, javaVersion: { component: 'java-runtime-delta', majorVersion: 21 },
  }))
})

const service = (logger = spyLogger()) => new SkinService({ files: new FileSkinFiles(xmclDownloader({ retryBaseDelay: 5 })), store, logger, pins, timeoutMs: 10_000 })
const modsDir = () => join(gameDir, 'mods')
const ourJar = 'mc-world-CustomSkinLoader_Universal-15.1.jar'

describe('skin setup in a game folder', () => {
  it('installs the Fabric profile, its libraries, our mod and the config; the game version resolves through XMCL', async () => {
    const r = await service().prepare('test-1.0', gameDir)
    expect(r).toEqual({ versionId: 'fabric-loader-9.9-test-1.0', skins: 'on' })
    expect(readFileSync(join(modsDir(), ourJar), 'utf8')).toBe('custom skin loader bytes')
    expect(readFileSync(join(gameDir, 'libraries/net/fabricmc/fabric-loader/9.9/fabric-loader-9.9.jar'), 'utf8')).toBe('fabric loader bytes')
    const config = JSON.parse(readFileSync(join(gameDir, 'CustomSkinLoader', 'CustomSkinLoader.json'), 'utf8'))
    expect(config.loadlist[0]).toEqual({ name: 'MCWorld', type: 'CustomSkinAPI', root: 'https://mc-world.egorka.fun/api/skins/csl/' })
    const resolved = await Version.parse(gameDir, r.versionId)
    expect(resolved.mainClass).toBe('net.fabricmc.loader.impl.launch.knot.KnotClient')
    expect(resolved.libraries.map((l) => l.name)).toContain('net.fabricmc:fabric-loader:9.9')
    expect(resolved.javaVersion.majorVersion).toBe(21)
    expect(store.data.get('managedMods')).toEqual({ [gameDir]: [ourJar] })
  })

  it('the vanilla version JSON is never changed', async () => {
    const vanilla = join(gameDir, 'versions', 'test-1.0', 'test-1.0.json')
    const before = readFileSync(vanilla)
    await service().prepare('test-1.0', gameDir)
    expect(readFileSync(vanilla).equals(before)).toBe(true)
  })

  it('a second launch downloads nothing', async () => {
    await service().prepare('test-1.0', gameDir)
    requests = []
    expect((await service().prepare('test-1.0', gameDir)).skins).toBe('on')
    expect(requests).toEqual([])
  })

  it('a damaged library is downloaded again', async () => {
    await service().prepare('test-1.0', gameDir)
    writeFileSync(join(gameDir, 'libraries/org/ow2/asm/asm/1.0/asm-1.0.jar'), 'tampered!')
    requests = []
    expect((await service().prepare('test-1.0', gameDir)).skins).toBe('on')
    expect(requests).toEqual(['/maven/org/ow2/asm/asm/1.0/asm-1.0.jar'])
    expect(readFileSync(join(gameDir, 'libraries/org/ow2/asm/asm/1.0/asm-1.0.jar'), 'utf8')).toBe('asm bytes')
  })

  it('keeps the player\'s mods and other files in mods/', async () => {
    mkdirSync(modsDir(), { recursive: true })
    writeFileSync(join(modsDir(), 'sodium.jar'), 'player mod')
    writeFileSync(join(modsDir(), 'readme.txt'), 'notes')
    await service().prepare('test-1.0', gameDir)
    expect(readdirSync(modsDir()).sort()).toEqual([ourJar, 'readme.txt', 'sodium.jar'])
  })

  it('removes only our older jar after an update', async () => {
    const old = 'mc-world-CustomSkinLoader_Universal-15.0.jar'
    mkdirSync(modsDir(), { recursive: true })
    writeFileSync(join(modsDir(), old), 'old')
    writeFileSync(join(modsDir(), 'mc-world-something-else.jar'), 'not ours')
    store.set('managedMods', { [gameDir]: [old] })
    await service().prepare('test-1.0', gameDir)
    expect(readdirSync(modsDir()).sort()).toEqual([ourJar, 'mc-world-something-else.jar'])
  })

  it('switches between a bundled compatibility jar and the default jar without loading both', async () => {
    const compat = SKIN_PINS.profiles['26.4']!.customSkinLoader!
    const bundled = new URL('../../resources/bundled/skin-mods/', import.meta.url)
    const compatible = new SkinService({
      files: new FileSkinFiles(xmclDownloader({ retryBaseDelay: 5 }), bundled),
      store,
      logger: spyLogger(),
      pins: {
        ...pins,
        profiles: {
          ...pins.profiles,
          '26.4': { ...pins.profiles['test-1.0']!, id: 'fabric-loader-9.9-26.4', customSkinLoader: compat },
        },
      },
    })
    const bundledJar = `mc-world-${compat.fileName}`
    await compatible.prepare('test-1.0', gameDir)
    requests = []
    expect((await compatible.prepare('26.4', gameDir)).skins).toBe('on')
    expect(requests).toEqual([])
    expect(readdirSync(modsDir())).toEqual([bundledJar])
    expect(sha('sha256', readFileSync(join(modsDir(), bundledJar)))).toBe(compat.sha256)
    expect((await compatible.prepare('test-1.0', gameDir)).skins).toBe('on')
    expect(readdirSync(modsDir())).toEqual([ourJar])
  })

  it('does not add a second copy when the player has their own CustomSkinLoader', async () => {
    mkdirSync(modsDir(), { recursive: true })
    writeFileSync(join(modsDir(), 'CustomSkinLoader_Fabric-14.28.jar'), 'player copy')
    const logger = spyLogger()
    const r = await service(logger).prepare('test-1.0', gameDir)
    expect(r.skins).toBe('on')
    expect(readdirSync(modsDir())).toEqual(['CustomSkinLoader_Fabric-14.28.jar'])
    expect(logger.entries.some((e) => /their own CustomSkinLoader/.test(e.msg))).toBe(true)
  })

  it('a version without Fabric starts vanilla and writes nothing', async () => {
    const r = await service().prepare('1.12.2', gameDir)
    expect(r).toEqual({ versionId: '1.12.2', skins: 'unsupported' })
    expect(existsSync(modsDir())).toBe(false)
    expect(existsSync(join(gameDir, 'CustomSkinLoader'))).toBe(false)
    expect(requests).toEqual([])
  })

  it('a download failure starts vanilla without the Fabric profile', { timeout: 60_000 }, async () => {
    failing.add('/maven/net/fabricmc/fabric-loader/9.9/fabric-loader-9.9.jar')
    const logger = spyLogger()
    const r = await service(logger).prepare('test-1.0', gameDir)
    expect(r).toEqual({ versionId: 'test-1.0', skins: 'failed' })
    expect(existsSync(join(gameDir, 'versions', 'fabric-loader-9.9-test-1.0'))).toBe(false)
    expect(logger.entries.some((e) => e.level === 'warn' && /starting vanilla/.test(e.msg))).toBe(true)
  })

  it('a file that does not match its pinned SHA-256 is refused', async () => {
    bodies.set('/cdn/CustomSkinLoader_Universal-15.1.jar', Buffer.from('custom skin loader bytez'))
    try {
      const r = await service().prepare('test-1.0', gameDir)
      expect(r.skins).toBe('failed')
      expect(existsSync(join(gameDir, 'versions', 'fabric-loader-9.9-test-1.0'))).toBe(false)
    } finally {
      bodies.set('/cdn/CustomSkinLoader_Universal-15.1.jar', Buffer.from('custom skin loader bytes'))
    }
  })

  it('keeps the player\'s CustomSkinLoader settings but always uses our load list', async () => {
    mkdirSync(join(gameDir, 'CustomSkinLoader'), { recursive: true })
    writeFileSync(join(gameDir, 'CustomSkinLoader', 'CustomSkinLoader.json'), JSON.stringify({ version: '15.1', buildNumber: 41, enableCape: false, loadlist: [{ name: 'LittleSkin', type: 'CustomSkinAPI', root: 'https://littleskin.cn/csl/' }] }))
    await service().prepare('test-1.0', gameDir)
    const config = JSON.parse(readFileSync(join(gameDir, 'CustomSkinLoader', 'CustomSkinLoader.json'), 'utf8'))
    expect(config).toMatchObject({ buildNumber: 41, enableCape: false })
    expect(config.loadlist.map((p: { name: string }) => p.name)).toEqual(['MCWorld', 'Mojang'])
  })
})
