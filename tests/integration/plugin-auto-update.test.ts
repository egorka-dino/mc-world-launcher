import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServerAddons } from '../../src/adapters/hosting/serverAddons'
import { freePort, spawnServer } from '../../src/adapters/hosting/serverProcess'
import { ownServerFiles } from '../../src/adapters/hosting/ownServerFiles'
import { JoinModFiles } from '../../src/adapters/minecraft/joinMods'
import { ModCatalog } from '../../src/adapters/minecraft/modCatalog'
import { Modrinth } from '../../src/adapters/minecraft/modrinth'
import type { PluginSource } from '../../src/adapters/minecraft/modSet'
import type { AddonServer } from '../../src/core/services/Addons'
import { FriendsService } from '../../src/core/services/FriendsService'
import type { FriendsDeps } from '../../src/core/services/FriendsService'
import { HostedServerController } from '../../src/core/services/HostedServer'
import { OwnServerActions } from '../../src/core/services/OwnServerActions'
import { LauncherError } from '../../src/shared/errors'
import type { FriendMod } from '../../src/shared/friendMods'
import { DEFAULT_HOSTED_CONFIG } from '../../src/shared/friends'
import type { AddonKind } from '../../src/shared/mods'
import type { Plugin } from '../../src/shared/plugins'
import { modJar, pluginJar } from '../helpers/jars'
import { LONG } from '../helpers/modrinthSite'
import { sha256 } from '../helpers/pluginSite'

const VERSION = '26.3'
/** Only what is certain not to come is waited for shortly. */
const SHORT: Record<string, Partial<typeof LONG>> = { 'the site does not answer': { catalogMs: 150 }, 'the download hangs': { quietMs: 150 } }
const limitsFor = (name: string) => ({ ...LONG, ...SHORT[name] })
const sha512 = (bytes: Buffer) => createHash('sha512').update(bytes).digest('hex')
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
let root: string
const ends: (() => Promise<unknown>)[] = []
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'mcwl-auto-')) })
afterEach(async () => {
  await Promise.all(ends.splice(0).map((end) => end()))
  await rm(root, { recursive: true, force: true })
})

/** The catalog of MC World: the versions as the site gives them, the newest first. */
class Catalog implements PluginSource {
  readonly versions: { version: string; jar: Buffer; needs: string[] }[] = []
  /** What happens to the question and to the file. */
  asked = 0
  loaded = 0
  answer: 'ok' | 'offline' | 'hangs' | 'refused' = 'ok'
  file: 'ok' | 'spoiled' | 'hangs' | 'full' = 'ok'
  gate: Promise<void> | undefined
  constructor(private readonly loader: 'fabric' | 'paper' = 'fabric', private readonly side: Plugin['side'] = 'both') {}

  publish(version: string, jar: Buffer, needs: string[] = []): void { this.versions.unshift({ version, jar, needs }) }

  readonly find: PluginSource['find'] = async (slug) => {
    this.asked++
    if (this.answer === 'hangs') return new Promise(() => undefined)
    if (this.answer === 'offline') throw new LauncherError('ACCOUNT_UNAVAILABLE')
    const [first] = this.versions
    if (this.answer === 'refused' || !first) throw new LauncherError('MOD_UNAVAILABLE')
    return {
      plugin: { slug, name: slug, summary: '', side: this.side, loader: this.loader } as Plugin,
      version: {
        version: first.version, minecraft: [VERSION], publishedAt: '2026-12-20T10:00:00Z', changelog: '', config: [],
        dependencies: first.needs.map((project) => ({ source: 'modrinth', project, required: true })),
        file: { name: `${slug}-${first.version}.jar`, url: 'https://github.com/x', sha256: sha256(first.jar), size: first.jar.length },
      },
    }
  }

  readonly download: PluginSource['download'] = async (file, destination, { signal, onBytes } = {}) => {
    this.loaded++
    await this.gate
    const { jar } = this.versions.find((one) => sha256(one.jar) === file.sha256)!
    if (this.file === 'spoiled') throw new LauncherError('CHECKSUM_MISMATCH')
    await writeFile(destination, jar.subarray(0, 10))
    if (this.file === 'full') throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    if (this.file === 'hangs') return new Promise((_, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    await writeFile(destination, jar)
    onBytes?.(jar.length)
    return sha512(jar)
  }
}

/** Modrinth with one project that has got a newer version too. */
const API_ID = 'P7dR8mSH', API: { version: string; jar: Buffer }[] = []
const publishApi = (version: string) => API.unshift({ version, jar: modJar('fabric-api', { version }) })
const modrinth = () => new Modrinth(async (input) => {
  const url = new URL(String(input))
  if (url.hostname === 'cdn.modrinth.com') return new Response(API.find(({ version }) => url.pathname.includes(version))!.jar)
  if (/^\/v2\/project\/(?:fabric-api|P7dR8mSH)$/.test(url.pathname)) return Response.json({ id: API_ID, title: 'Fabric API', description: 'API', downloads: 1, icon_url: null })
  if (url.pathname === `/v2/project/${API_ID}/version`) return Response.json(API.map(({ version, jar }, i) => ({
    id: `Fapi${version.replace('.', '')}`, project_id: API_ID, version_number: version, version_type: 'release', date_published: `2026-12-${20 - i}T10:00:00Z`, game_versions: [VERSION], loaders: ['fabric'], dependencies: [],
    files: [{ url: `https://cdn.modrinth.com/fapi-${version}.jar`, filename: `fapi-${version}.jar`, size: jar.length, primary: true, hashes: { sha512: sha512(jar) } }],
  })))
  if (url.pathname.startsWith('/v2/version_files')) return Response.json({})
  return new Response(null, { status: 404 })
})
beforeEach(() => { API.length = 0; publishApi('1.0') })
const spark = (version: string, more = {}) => modJar('spark', { version, ...more })

function watcher(signal?: AbortSignal) {
  const failed: string[] = [], progress: number[] = []
  return { failed, progress, watch: { signal, progress: (f: number) => void progress.push(f), failed: (_id: string, e: unknown) => void failed.push((e as { code?: string }).code ?? String(e)) } }
}

describe('before a start of the game', () => {
  async function game(limits = LONG) {
    const plugins = new Catalog('fabric')
    const dir = join(root, 'game'), shelf = join(root, 'server-mods'), catalog = new ModCatalog(join(root, 'mods'), modrinth(), plugins, shelf, limits)
    await mkdir(join(dir, 'mods'), { recursive: true })
    const files = new JoinModFiles(shelf, catalog, modrinth(), () => dir)
    const act = (action: 'install' | 'disable' | 'remove', id = 'mcw:spark') => catalog.change(dir, { kind: 'mod', version: VERSION, id, action })
    return {
      dir, catalog, plugins, files, act, shelf,
      update: async (signal?: AbortSignal) => { const w = watcher(signal); await catalog.update(dir, VERSION, w.watch); return w },
      list: async () => (await catalog.list(dir, VERSION)).items.map(({ id, version, enabled }) => `${id} ${version}${enabled ? '' : ' off'}`),
      jars: async () => (await readdir(join(root, 'mods'), { recursive: true })).filter((name) => /\.jar|\.tmp/.test(name)).length,
    }
  }

  it('takes the new version with what it now needs, tells how it goes, and leaves Modrinth, settings and the own files alone', async () => {
    const m = await game()
    m.plugins.publish('1', spark('1'))
    await m.act('install')
    await m.act('install', API_ID)
    publishApi('2.0')
    await mkdir(join(m.dir, 'config'))
    await writeFile(join(m.dir, 'config', 'spark.yaml'), 'key: mine')
    await writeFile(join(m.dir, 'mods', 'mine.jar'), modJar('mine'))
    m.plugins.publish('2', spark('2', { depends: { 'fabric-api': '*' } }), ['fabric-api'])
    const { failed, progress } = await m.update()
    expect([failed, progress.at(-1)]).toEqual([[], 1])
    expect(await m.list()).toEqual(['mcw:spark 2', `${API_ID} 1.0`])
    expect([await m.jars(), Boolean(await m.catalog.prepare(m.dir, VERSION))]).toEqual([2, true])
    expect([await readFile(join(m.dir, 'config', 'spark.yaml'), 'utf8'), await readdir(join(m.dir, 'mods'))]).toEqual(['key: mine', ['mine.jar']])
    // Nothing new: nothing is downloaded.
    m.plugins.loaded = 0
    expect((await m.update()).progress).toEqual([])
    expect(m.plugins.loaded).toBe(0)
  })

  it('installs a new requirement, and does not ask the catalog without its mods', async () => {
    const m = await game()
    await m.act('install', API_ID)
    await m.update()
    expect(m.plugins.asked).toBe(0)
    await m.act('remove', API_ID)
    m.plugins.publish('1', spark('1'))
    await m.act('install')
    m.plugins.publish('2', spark('2'), ['fabric-api'])
    await m.update()
    expect(await m.list()).toEqual(['mcw:spark 2', `${API_ID} 1.0`])
  })

  it('goes back when the site takes the newest version back', async () => {
    const m = await game()
    m.plugins.publish('1', spark('1'))
    m.plugins.publish('2', spark('2'))
    await m.act('install')
    m.plugins.versions.shift()
    await m.update()
    expect(await m.list()).toEqual(['mcw:spark 1'])
    // Nothing fits any more: the installed one stays.
    m.plugins.versions.length = 0
    await m.update()
    expect(await m.list()).toEqual(['mcw:spark 1'])
    expect(await m.catalog.prepare(m.dir, VERSION)).toBeTruthy()
  })

  it('a mod that is off stays off', async () => {
    const m = await game()
    m.plugins.publish('1', spark('1'))
    await m.act('install')
    await m.act('disable')
    m.plugins.publish('2', spark('2'), ['fabric-api'])
    await m.update()
    expect(await m.list()).toEqual(['mcw:spark 2 off'])
  })

  it.each([
    ['no network', (c: Catalog) => { c.answer = 'offline' }],
    ['no access', (c: Catalog) => { c.answer = 'refused' }],
    ['the site does not answer', (c: Catalog) => { c.answer = 'hangs' }],
    ['a wrong sha256', (c: Catalog) => { c.file = 'spoiled' }],
    ['no space', (c: Catalog) => { c.file = 'full' }],
    ['the download hangs', (c: Catalog) => { c.file = 'hangs' }],
    ['no such requirement', (c: Catalog) => { c.publish('3', spark('3'), ['nothing']) }],
    ['not a mod', (c: Catalog) => { c.publish('3', Buffer.from('text')) }],
    ['it needs what is not there', (c: Catalog) => { c.publish('3', spark('3', { depends: { moon: '*' } })) }],
    ['another mod does not agree to it', (c: Catalog) => { c.publish('3', spark('3')) }],
  ])('starts with the earlier version whole: %s', async (name, spoil) => {
    const m = await game(limitsFor(name))
    m.plugins.publish('1', spark('1'))
    await m.act('install')
    await writeFile(join(m.dir, 'mods', 'addon.jar'), modJar('addon', { depends: { spark: '<3' } }))
    m.plugins.publish('2', spark('2'))
    spoil(m.plugins)
    const started = Date.now(), { failed } = await m.update()
    expect(failed).toHaveLength(1)
    expect(Date.now() - started).toBeLessThan(10_000)
    expect([await m.list(), await m.jars(), Boolean(await m.catalog.prepare(m.dir, VERSION))]).toEqual([['mcw:spark 1'], 1, true])
  })

  it('two starts wait for one update, and a cancelled one changes nothing', async () => {
    const m = await game(), stop = new AbortController()
    m.plugins.publish('1', spark('1'))
    await m.act('install')
    m.plugins.publish('2', spark('2'))
    let open = () => undefined as void
    m.plugins.gate = new Promise((r) => { open = r })
    const first = m.update(stop.signal), second = m.update()
    await vi.waitFor(() => expect(m.plugins.loaded).toBe(1))
    stop.abort()
    open()
    await Promise.all([first, second])
    expect([await m.list(), m.plugins.loaded]).toEqual([['mcw:spark 1'], 1])
    await m.update()
    expect(await m.list()).toEqual(['mcw:spark 2'])
  })

  it('a server that still works with the earlier version gets it in the game, and only there', async () => {
    const m = await game(), old = spark('1'), mod: FriendMod = { id: 'spark', name: 'Мод spark', version: '1', sha512: sha512(old) }
    m.plugins.publish('1', old)
    await m.act('install')
    expect([await m.files.compare(VERSION, [mod]), await m.files.atHand(VERSION, [mod])]).toMatchObject([{ add: [], unknown: [] }, []])
    m.plugins.publish('2', spark('2'))
    await m.update()
    expect(await m.files.compare(VERSION, [mod])).toMatchObject({ add: [mod], unknown: [] })
    expect(await m.files.atHand(VERSION, [mod, { ...mod, id: 'other' }])).toEqual([mod])
    await m.files.prepare(VERSION, { key: 'k', mods: [mod] }, [])
    expect((await readFile(join(m.shelf, 'join.txt'), 'utf8')).trim()).toBe(join(m.shelf, `${sha512(old)}.jar`))
    expect(await m.list()).toEqual(['mcw:spark 2'])
  })
})

describe('before a start of an own server', () => {
  async function server(kind: AddonKind = 'server-mod', limits = LONG) {
    const plugins = new Catalog(kind === 'plugin' ? 'paper' : 'fabric')
    const at: AddonServer = { dir: join(root, 'srv'), version: VERSION, kind, mobs: false }, addons = new ServerAddons(modrinth(), 50, plugins, limits)
    await mkdir(at.dir)
    const folder = join(at.dir, kind === 'plugin' ? 'plugins' : 'mods')
    return {
      at, addons, plugins, folder,
      act: (change: Parameters<ServerAddons['change']>[1]) => addons.change(at, change, () => true),
      install: () => addons.change(at, { action: 'install', project: 'mcw:spark' }, () => true),
      update: async (signal?: AbortSignal) => { const w = watcher(signal); await addons.update(at, w.watch); return w },
      files: async () => (await readdir(folder)).sort(),
      clean: async () => !(await addons.pending(at)) && !(await readdir(at.dir)).some((name) => name.startsWith('.mc-world')),
    }
  }

  it.each(['plugin', 'server-mod'] as const)('updates, goes back, keeps what is off and the settings: %s', async (kind) => {
    const jar = (version: string) => (kind === 'plugin' ? pluginJar('Spark', `# ${version}\n`) : spark(version)), m = await server(kind)
    m.plugins.publish('1', jar('1'))
    await m.install()
    await mkdir(join(m.folder, 'Spark'))
    await writeFile(join(m.folder, 'Spark', 'config.yml'), 'a: 1')
    m.plugins.publish('2', jar('2'))
    expect((await m.update()).failed).toEqual([])
    expect([await m.files(), await m.clean()]).toEqual([['Spark', 'spark-2.jar'], true])
    m.plugins.versions.shift()
    await m.update()
    expect(await m.files()).toEqual(['Spark', 'spark-1.jar'])
    await m.act({ action: 'disable', file: 'spark-1.jar' })
    m.plugins.publish('3', jar('3'))
    await m.update()
    expect([await m.files(), await readFile(join(m.folder, 'Spark', 'config.yml'), 'utf8')]).toEqual([['Spark', 'spark-3.jar.disabled'], 'a: 1'])
  })

  it('leaves mods from Modrinth and the files of the owner alone', async () => {
    const m = await server()
    m.plugins.publish('1', spark('1'), ['fabric-api'])
    await m.install()
    await writeFile(join(m.folder, 'mine.jar'), modJar('mine'))
    publishApi('2.0')
    m.plugins.publish('2', spark('2'), ['fabric-api'])
    await m.update()
    expect(await m.files()).toEqual(['fapi-1.0.jar', 'mine.jar', 'spark-2.jar'])
    expect(await m.addons.fromCatalog(m.at)).toMatchObject([{ id: 'spark', version: '2' }])
  })

  it.each([
    ['no network', (c: Catalog) => { c.answer = 'offline' }],
    ['the site does not answer', (c: Catalog) => { c.answer = 'hangs' }],
    ['a wrong sha256', (c: Catalog) => { c.file = 'spoiled' }],
    ['no space', (c: Catalog) => { c.file = 'full' }],
    ['the download hangs', (c: Catalog) => { c.file = 'hangs' }],
    ['it needs what is not there', (c: Catalog) => { c.publish('3', spark('3', { depends: { moon: '*' } })) }],
  ])('starts with the earlier version whole: %s', async (name, spoil) => {
    const m = await server('server-mod', limitsFor(name))
    m.plugins.publish('1', spark('1'))
    await m.install()
    m.plugins.publish('2', spark('2'))
    spoil(m.plugins)
    expect((await m.update()).failed).toHaveLength(1)
    expect([await m.files(), await m.clean()]).toEqual([['spark-1.jar'], true])
  })

  it('a file that cannot be put in its place brings everything back', async () => {
    const m = await server()
    m.plugins.publish('1', spark('1'))
    await m.install()
    m.plugins.publish('2', spark('2'), ['fabric-api'])
    // The new files are in the stage, the old one is already gone, and then the folder of the server says no once.
    const inner = m.addons as unknown as { apply(server: AddonServer): Promise<unknown> }, apply = inner.apply.bind(m.addons)
    vi.spyOn(inner, 'apply').mockImplementationOnce(async (at) => {
      await rm(join(m.folder, 'spark-1.jar'))
      const stage = join(m.at.dir, '.mc-world-addons'), first = (await readdir(stage)).find((name) => name === `${sha512(API[0]!.jar).slice(0, 32)}.jar`)!
      await writeFile(join(m.folder, 'fapi-1.0.jar'), await readFile(join(stage, first)))
      await rm(join(stage, first))
      void at
      throw new LauncherError('SERVER_BUSY')
    })
    expect((await m.update()).failed).toEqual(['SERVER_BUSY'])
    expect([await m.files(), await m.clean(), await readFile(join(m.folder, 'spark-1.jar'))]).toEqual([['spark-1.jar'], true, spark('1')])
    expect((await m.addons.list(m.at)).map((a) => `${a.file} ${a.source}`)).toEqual(['spark-1.jar mcworld'])
    vi.mocked(inner.apply).mockImplementation(apply)
    expect((await m.update()).failed).toEqual([])
    expect(await m.files()).toEqual(['fapi-1.0.jar', 'spark-2.jar'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that cannot be written keeps the earlier version', async () => {
    const m = await server()
    m.plugins.publish('1', spark('1'))
    await m.install()
    m.plugins.publish('2', spark('2'))
    await chmod(m.folder, 0o555)
    try {
      expect((await m.update()).failed).toHaveLength(1)
      expect(await m.files()).toEqual(['spark-1.jar'])
    } finally {
      await chmod(m.folder, 0o755)
    }
  })
})

describe('the ways to start an own server', () => {
  async function setup(limits = LONG) {
    const plugins = new Catalog('fabric'), addons = new ServerAddons(modrinth(), 50, plugins, limits), data = new Map<string, unknown>(), plays: unknown[][] = []
    const server = new HostedServerController({
      ensureJava: async () => ({ path: process.execPath, version: '25', major: 25, arch: 'arm64', source: 'managed' }), ensureJar: async () => 'server.jar',
      spawn: (_java, args, cwd) => spawnServer(process.execPath, [resolve('tests/fixtures/fake-server.mjs'), ...args], cwd), freePort, memoryMb: () => 1024, logger, stopTimeoutMs: 1500,
    })
    const friends = new FriendsService({
      store: { get: (k: string) => data.get(k), set: (k: string, v: unknown) => void data.set(k, v) }, server, serversDir: root, copy: {}, logger, addons,
      net: { send: async () => undefined, onEvent: () => () => undefined }, coordinator: { createRoom: async () => ({ code: 'ABCDEFGH', hostToken: 't' }), info: async () => ({}) },
      nickname: () => 'Steve', account: () => null, withAccountToken: () => null, onGameStopped: () => () => undefined, play: async (...args: unknown[]) => void plays.push(args), record: () => undefined,
    } as unknown as FriendsDeps)
    ends.push(() => friends.shutdown())
    const { servers } = await friends.createServer('Мир', { ...DEFAULT_HOSTED_CONFIG, type: 'fabric', version: VERSION }), id = servers[0]!.id
    const actions = new OwnServerActions({ friends, server, files: ownServerFiles, download: async () => Buffer.alloc(0), siteOrigin: 'https://site.test', logger })
    plugins.publish('1', spark('1'))
    await friends.changeAddon(id, { action: 'install', project: 'mcw:spark' })
    const until = (status: string) => vi.waitFor(() => expect(friends.state().servers[0]!.status).toBe(status), { timeout: 8000 })
    return { plugins, friends, id, actions, plays, until, files: () => readdir(join(root, id, 'mods')) }
  }

  it('the launcher, its restart, and the site update; a working server is not touched', async () => {
    const m = await setup()
    m.plugins.publish('2', spark('2'))
    await m.friends.startServer(m.id)
    await m.until('running')
    expect(await m.files()).toEqual(['spark-2.jar'])
    m.plugins.publish('3', spark('3'))
    await m.friends.playOwn(m.id)
    expect(await m.files()).toEqual(['spark-2.jar'])
    expect(m.plays[0]![2]).toMatchObject({ mods: [], own: [{ id: 'spark', version: '2' }] })
    await m.friends.restartServer(m.id)
    await m.until('running')
    expect(await m.files()).toEqual(['spark-3.jar'])
    m.plugins.publish('4', spark('4'))
    expect(await m.actions.perform(m.id, { kind: 'server.restart', evenWithPlayers: true })).toEqual({ ok: true, value: {} })
    await m.until('running')
    expect(await m.files()).toEqual(['spark-4.jar'])
    await m.friends.stopServer(m.id)
    m.plugins.publish('5', spark('5'))
    expect(await m.actions.perform(m.id, { kind: 'server.start' })).toEqual({ ok: true, value: {} })
    await m.until('running')
    expect(await m.files()).toEqual(['spark-5.jar'])
  })

  it('starts without the catalog, and a stop during the download leaves the earlier version', async () => {
    const m = await setup(limitsFor('the site does not answer'))
    m.plugins.publish('2', spark('2'))
    m.plugins.answer = 'hangs'
    await m.friends.startServer(m.id)
    await m.until('running')
    expect(await m.files()).toEqual(['spark-1.jar'])
    await m.friends.stopServer(m.id)
    Object.assign(m.plugins, { answer: 'ok', file: 'hangs' })
    await m.friends.startServer(m.id)
    await vi.waitFor(() => expect(m.plugins.loaded).toBe(2))
    expect(m.friends.state().servers[0]!.status).toBe('preparing')
    await m.friends.stopServer(m.id)
    expect([m.friends.state().servers[0]!.status, await m.files()]).toEqual(['stopped', ['spark-1.jar']])
  })
})
