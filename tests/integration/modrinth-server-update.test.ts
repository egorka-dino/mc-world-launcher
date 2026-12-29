import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOB_PLUGINS } from '../../src/adapters/hosting/paperServer'
import { ServerAddons } from '../../src/adapters/hosting/serverAddons'
import { COPY, serverCopy } from '../../src/adapters/hosting/serverCopy'
import { freePort, spawnServer } from '../../src/adapters/hosting/serverProcess'
import type { AddonServer } from '../../src/core/services/Addons'
import { FriendsService } from '../../src/core/services/FriendsService'
import type { FriendsDeps } from '../../src/core/services/FriendsService'
import { HostedServerController } from '../../src/core/services/HostedServer'
import type { ServerCopy } from '../../src/core/services/MobSupport'
import { LauncherError } from '../../src/shared/errors'
import { DEFAULT_HOSTED_CONFIG } from '../../src/shared/friends'
import type { AddonKind } from '../../src/shared/mods'
import { modJar } from '../helpers/jars'
import { LONG, ModrinthSite } from '../helpers/modrinthSite'
import { storedZip } from '../helpers/storedZip'

const GAME = '26.3', ID = '11111111-2222-4333-8444-555555555555'
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
const ends: (() => Promise<unknown>)[] = []
let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'mcwl-renew-')) })
afterEach(async () => { await Promise.all(ends.splice(0).map((end) => end())); await rm(root, { recursive: true, force: true }) })

const mod = (id: string, version: string, more: Record<string, unknown> = {}) => modJar(id, { version, ...more })
const plugin = (name: string, version: string) => storedZip({ 'plugin.yml': `name: ${name}\nversion: '${version}'\nmain: a.B\n` })

async function setup(kind: AddonKind = 'server-mod', o: { data?: Record<string, unknown>; copy?: Partial<ServerCopy>; limits?: typeof LONG } = {}) {
  const site = new ModrinthSite(GAME, kind === 'plugin' ? 'paper' : 'fabric'), dir = join(root, ID), type = kind === 'plugin' ? 'paper' as const : 'fabric' as const
  const data = new Map<string, unknown>([['friends.servers', [{ id: ID, name: 'Мир', code: 'ABCDEFGH', hostToken: 't', config: { ...DEFAULT_HOSTED_CONFIG, type, version: GAME }, ...o.data }]]])
  await mkdir(join(dir, 'world', 'region'), { recursive: true })
  await writeFile(join(dir, 'world', 'level.dat'), 'castle')
  await writeFile(join(dir, 'world', 'session.lock'), '')
  await writeFile(join(dir, 'server.properties'), 'level-name=world\nmotd=Мир\n')
  const plays: unknown[][] = [], steps: string[] = []
  const launch = () => {
    const server = new HostedServerController({
      ensureJava: async () => ({ path: process.execPath, version: '25', major: 25, arch: 'arm64', source: 'managed' }), ensureJar: async () => 'server.jar',
      spawn: (_java, args, cwd) => { steps.push('start'); return spawnServer(process.execPath, [resolve('tests/fixtures/fake-server.mjs'), ...args], cwd) }, freePort, memoryMb: () => 1024, logger, stopTimeoutMs: 1500,
    })
    const friends = new FriendsService({
      store: { get: (k: string) => structuredClone(data.get(k)), set: (k: string, v: unknown) => void data.set(k, structuredClone(v)) }, server, serversDir: root, logger,
      addons: new ServerAddons(site.client(), 50, undefined, o.limits ?? LONG), copy: { ...serverCopy, ...o.copy },
      net: { send: async () => undefined, onEvent: () => () => undefined }, coordinator: { info: async () => ({}) },
      nickname: () => 'Steve', account: () => null, withAccountToken: () => null, onGameStopped: () => () => undefined, play: async (...args: unknown[]) => void plays.push(args), record: () => undefined,
    } as unknown as FriendsDeps)
    ends.push(() => friends.shutdown())
    return friends
  }
  const friends = launch(), folder = join(dir, kind === 'plugin' ? 'plugins' : 'mods')
  return {
    site, dir, folder, friends, launch, plays, steps, data,
    install: async (...ids: string[]) => { for (const project of ids) await friends.changeAddon(ID, { action: 'install', project }) },
    until: (status: string, who = friends) => vi.waitFor(() => expect(who.state().servers[0]!.status).toBe(status), { timeout: 8000 }),
    jars: async () => (await readdir(folder)).filter((name) => /\.jar/.test(name)).sort(),
    world: (at = dir) => readFile(join(at, 'world', 'level.dat'), 'utf8'),
    build: (text: string) => writeFile(join(dir, 'world', 'level.dat'), text),
    copies: async () => (await readdir(dir)).filter((name) => name.startsWith(COPY)),
    clean: async () => !(await readdir(dir)).some((name) => name.startsWith('.mc-world')),
  }
}

describe('«Обновить всё» on a server that does not work', () => {
  it.each(['server-mod', 'plugin'] as const)('updates what is from Modrinth after a copy, and nothing before the button: %s', async (kind) => {
    const m = await setup(kind), jar = (id: string, version: string) => (kind === 'plugin' ? plugin(id, version) : mod(id, version))
    m.site.publish('Aa', '1.0', jar('aa', '1.0'))
    m.site.publish('Bb', '1.0', jar('bb', '1.0'))
    await m.install('Aa', 'Bb')
    await writeFile(join(m.folder, 'mine.jar'), jar('mine', '1.0'))
    await m.friends.changeAddon(ID, { action: 'disable', file: 'bb-1.0.jar' })
    expect(await m.friends.addonUpdates(ID)).toEqual({ titles: [], copy: null })
    m.site.publish('Aa', '2.0', jar('aa', '2.0'), { needs: [{ project: 'Lib' }] })
    m.site.publish('Lib', '1.0', jar('lib', '1.0'))
    m.site.publish('Bb', '2.0', jar('bb', '2.0'))
    const next = m.launch()
    await next.startServer(ID)
    await m.until('running', next)
    await next.stopServer(ID)
    expect(await m.jars()).toEqual(['aa-1.0.jar', 'bb-1.0.jar.disabled', 'mine.jar'])
    expect((await next.addonUpdates(ID)).titles.sort()).toEqual(['Aa', 'Bb'])
    const { kept, waiting } = await next.renewAddons(ID)
    expect([kept, waiting, await m.jars(), await m.clean()]).toEqual([[], false, ['aa-2.0.jar', 'bb-2.0.jar.disabled', 'lib-1.0.jar', 'mine.jar'], true])
    const { titles, copy } = await next.addonUpdates(ID)
    expect([titles, Date.now() - Date.parse(copy!) < 20_000]).toEqual([[], true])
    expect([await m.copies(), await m.world(join(m.dir, COPY)), (await readdir(join(m.dir, COPY, 'files', kind === 'plugin' ? 'plugins' : 'mods'))).sort()])
      .toEqual([[COPY], 'castle', ['aa-1.0.jar', 'bb-1.0.jar.disabled', 'mine.jar']])
  })

  it('changes what fits, names the rest, and does not offer it again until there is something new', async () => {
    const m = await setup()
    m.site.publish('Aa', '1.0', mod('aa', '1.0'))
    m.site.publish('Bb', '1.0', mod('bb', '1.0', { depends: { aa: '1.0' } }))
    m.site.publish('Cc', '1.0', mod('cc', '1.0'))
    await m.install('Aa', 'Bb', 'Cc')
    m.site.publish('Aa', '2.0', mod('aa', '2.0'))
    m.site.publish('Cc', '2.0', mod('cc', '2.0'))
    const next = m.launch()
    expect((await next.renewAddons(ID)).kept).toEqual(['Aa'])
    expect(await m.jars()).toEqual(['aa-1.0.jar', 'bb-1.0.jar', 'cc-2.0.jar'])
    expect((await m.launch().addonUpdates(ID)).titles).toEqual([])
    m.site.publish('Bb', '2.0', mod('bb', '2.0', { depends: { aa: '2.0' } }))
    const later = m.launch()
    expect((await later.addonUpdates(ID)).titles.sort()).toEqual(['Aa', 'Bb'])
    expect((await later.renewAddons(ID)).kept).toEqual([])
    expect([await m.jars(), await m.copies()]).toEqual([['aa-2.0.jar', 'bb-2.0.jar', 'cc-2.0.jar'], [COPY + ' 2']])
  })

  it('a version the owner keeps stays, and so does what depends on it', async () => {
    const m = await setup()
    m.site.publish('Aa', '1.0', mod('aa', '1.0'))
    m.site.publish('Bb', '1.0', mod('bb', '1.0'))
    await m.install('Aa', 'Bb')
    m.site.publish('Aa', '2.0', mod('aa', '2.0'))
    m.site.publish('Bb', '2.0', mod('bb', '2.0', { depends: { aa: '>=2.0' } }))
    const list = await m.friends.changeAddon(ID, { action: 'pin', file: 'aa-1.0.jar' })
    expect(list.map(({ title, pinned }) => [title, pinned])).toEqual([['Aa', true], ['Bb', false]])
    expect((await m.friends.addonUpdates(ID)).titles).toEqual(['Bb'])
    expect((await m.friends.renewAddons(ID)).kept).toEqual(['Bb'])
    // Nothing has changed, so there was nothing to copy.
    expect([await m.jars(), await m.copies()]).toEqual([['aa-1.0.jar', 'bb-1.0.jar'], []])
    await m.friends.changeAddon(ID, { action: 'unpin', file: 'aa-1.0.jar' })
    await m.friends.renewAddons(ID)
    expect(await m.jars()).toEqual(['aa-2.0.jar', 'bb-2.0.jar'])
  })

  it('does not touch the plugins for mobs that the launcher puts', async () => {
    const m = await setup('plugin'), pinned = MOB_PLUGINS.find(({ project }) => project)!
    const at: AddonServer = { dir: m.dir, version: GAME, kind: 'plugin', mobs: true }, addons = new ServerAddons(m.site.client(), 50, undefined, LONG)
    m.site.publish(pinned.project!, '99.0', plugin('BetterModel', '99.0'))
    m.site.publish('Aa', '1.0', plugin('aa', '1.0'))
    await m.install('Aa')
    m.site.publish('Aa', '2.0', plugin('aa', '2.0'))
    expect(await addons.newer(at)).toEqual(['Aa'])
    await addons.renew(at, async () => undefined, { progress: () => undefined, failed: () => undefined })
    expect(await m.jars()).toEqual(['aa-2.0.jar'])
  })

  it.each([
    ['no network', 'DOWNLOAD_FAILED', (m: Setup) => { m.site.api = 'offline' }],
    ['a wrong hash', 'CHECKSUM_MISMATCH', (m: Setup) => { m.site.cdn = 'spoiled' }],
    ['a file that does not come', null, (m: Setup) => { m.site.cdn = 'hangs' }],
    ['no space for the copy', 'DISK_FULL', () => { vi.spyOn(serverCopy, 'save') }],
  ])('everything stays as it was: %s', async (_name, code, spoil) => {
    const m = await setup('server-mod', _name === 'no space for the copy' ? { copy: { save: async () => { throw new LauncherError('DISK_FULL') } } } : _name === 'a file that does not come' ? { limits: { ...LONG, quietMs: 200 } } : {})
    m.site.publish('Aa', '1.0', mod('aa', '1.0'))
    await m.install('Aa')
    m.site.publish('Aa', '2.0', mod('aa', '2.0'))
    spoil(m)
    const error = await m.friends.renewAddons(ID).then(() => null, (e: unknown) => e as LauncherError)
    vi.restoreAllMocks()
    expect(error).toBeTruthy()
    if (code && code !== 'DOWNLOAD_FAILED') expect(error!.code).toBe(code)
    expect([await m.jars(), await m.copies(), await m.clean(), m.friends.state().servers[0]!.addons!.busy]).toEqual([['aa-1.0.jar'], [], true, false])
    await m.friends.startServer(ID)
    await m.until('running')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file that cannot be put in its place brings everything back', async () => {
    const m = await setup()
    m.site.publish('Aa', '1.0', mod('aa', '1.0'))
    await m.install('Aa')
    m.site.publish('Aa', '2.0', mod('aa', '2.0'))
    await chmod(m.folder, 0o555)
    try {
      await expect(m.friends.renewAddons(ID)).rejects.toBeTruthy()
    } finally {
      for (const folder of [m.folder, join(m.dir, COPY, 'files', 'mods')]) await chmod(folder, 0o755)
    }
    expect([await m.jars(), await m.world(), (await m.friends.addons(ID)).map(({ version }) => version)]).toEqual([['aa-1.0.jar'], 'castle', ['1.0']])
  })
})
type Setup = Awaited<ReturnType<typeof setup>>

describe('«Обновить всё» on a working server', () => {
  async function working(copy: Partial<ServerCopy> = {}) {
    const m = await setup('server-mod', { copy })
    m.site.publish('Aa', '1.0', mod('aa', '1.0'))
    await m.install('Aa')
    m.site.publish('Aa', '2.0', mod('aa', '2.0'))
    await m.friends.startServer(ID)
    await m.until('running')
    return m
  }

  it('changes nothing until the restart, says so, and then makes the copy before the start', async () => {
    const m = await working({ save: async (...a) => { m.steps.push('copy'); return serverCopy.save(...a) } })
    expect(await m.friends.renewAddons(ID)).toMatchObject({ waiting: true })
    expect([await m.jars(), await m.copies(), m.friends.state().servers[0]!.addons]).toMatchObject([['aa-1.0.jar'], [], { updateWaits: true }])
    await m.friends.restartServer(ID)
    await m.until('running')
    expect([await m.jars(), m.steps, m.friends.state().servers[0]!.addons!.updateWaits]).toEqual([['aa-2.0.jar'], ['start', 'copy', 'start'], undefined])
    // Only once: the next version waits for the button again.
    m.site.publish('Aa', '3.0', mod('aa', '3.0'))
    await m.friends.restartServer(ID)
    await m.until('running')
    expect(await m.jars()).toEqual(['aa-2.0.jar'])
  })

  it('starts with the earlier versions when it does not work out, and says why', async () => {
    const m = await working()
    await m.friends.renewAddons(ID)
    m.site.cdn = 'spoiled'
    await m.friends.restartServer(ID)
    await m.until('running')
    expect([await m.jars(), m.friends.state().servers[0]!.addons]).toMatchObject([['aa-1.0.jar'], { updateError: { code: 'CHECKSUM_MISMATCH' } }])
  })

  it('a stop in the middle leaves it for the next start', async () => {
    const m = await working()
    await m.friends.renewAddons(ID)
    await m.friends.stopServer(ID)
    m.site.cdn = 'hangs'
    const files = m.site.files
    await m.friends.startServer(ID)
    await vi.waitFor(() => expect(m.site.files).toBe(files + 1))
    await m.friends.stopServer(ID)
    expect(await m.jars()).toEqual(['aa-1.0.jar'])
    m.site.cdn = 'ok'
    await m.friends.startServer(ID)
    await m.until('running')
    expect(await m.jars()).toEqual(['aa-2.0.jar'])
  })
})

describe('back to the copy', () => {
  async function updated(o: Parameters<typeof setup>[1] = {}) {
    const m = await setup('plugin', o)
    m.site.publish('Aa', '1.0', plugin('aa', '1.0'))
    await m.install('Aa')
    await mkdir(join(m.folder, 'aa'))
    await writeFile(join(m.folder, 'aa', 'config.yml'), 'old: 1')
    await mkdir(join(m.dir, 'world_nether'))
    await writeFile(join(m.dir, 'world_nether', 'level.dat'), 'fortress')
    m.site.publish('Aa', '2.0', plugin('aa', '2.0'))
    await m.friends.renewAddons(ID)
    await writeFile(join(m.folder, 'aa', 'config.yml'), 'new: 2')
    await m.build('castle and a tower')
    await rm(join(m.dir, 'world_nether'), { recursive: true })
    await mkdir(join(m.dir, 'world_the_end'))
    return m
  }
  const all = async (m: Setup) => [await m.world(), await m.jars(), await readFile(join(m.folder, 'aa', 'config.yml'), 'utf8'), existsSync(join(m.dir, 'world_nether', 'level.dat')), existsSync(join(m.dir, 'world_the_end'))]
  const BEFORE = ['castle', ['aa-1.0.jar'], 'old: 1', true, false], AFTER = ['castle and a tower', ['aa-2.0.jar'], 'new: 2', false, true]

  it('brings the world, the plugins and their settings back, and the way forward stays open', async () => {
    const m = await updated()
    expect((await m.friends.restoreCopy(ID)).map(({ version }) => version)).toEqual(['1.0'])
    expect([await all(m), (await m.copies()).length]).toEqual([BEFORE, 1])
    expect(await readFile(join(m.dir, 'server.properties'), 'utf8')).toMatch(/level-name=world/)
    // What was there has become the copy.
    await m.friends.restoreCopy(ID)
    expect([await all(m), (await m.copies()).length]).toEqual([AFTER, 1])
    await m.friends.startServer(ID)
    await m.until('running')
    await expect(m.friends.restoreCopy(ID)).rejects.toMatchObject({ code: 'SERVER_BUSY' })
  })

  it('a launcher that was closed in the middle finishes it before any start', async () => {
    let broken = true
    const m = await updated({ copy: { restore: async (...a) => { if (broken) { await rm(join(a[0], 'world'), { recursive: true }); throw new Error('killed') } return serverCopy.restore(...a) } } })
    await expect(m.friends.restoreCopy(ID)).rejects.toThrow('killed')
    // The half of a world: nothing may be done with it.
    await expect(m.friends.startServer(ID)).rejects.toBeTruthy()
    await expect(m.friends.renewAddons(ID)).rejects.toMatchObject({ code: 'SERVER_BUSY' })
    broken = false
    const next = m.launch()
    next.recover()
    await next.startServer(ID)
    await m.until('running', next)
    const [world, jars] = await all(m)
    expect([world, jars, (m.data.get('friends.servers') as { restoring?: unknown }[])[0]!.restoring]).toEqual(['castle', ['aa-1.0.jar'], undefined])
  })

  it('a copy that was not finished is no copy and goes away; one the player has changed stays', async () => {
    const m = await updated(), [name] = await m.copies()
    await mkdir(join(m.dir, `${COPY} 7`))
    await writeFile(join(m.dir, `${COPY} 7`, 'copy.json'), JSON.stringify({ madeBy: 'mc-world-launcher', server: ID, id: 'x', complete: false, madeAt: '2099-01-01T00:00:00Z', level: 'world', world: null, entries: [] }))
    const next = m.launch()
    expect(Date.parse((await next.addonUpdates(ID)).copy!)).toBeLessThan(Date.UTC(2090, 0))
    next.recover()
    await vi.waitFor(async () => expect(await m.copies()).toEqual([name]))
    await writeFile(join(m.dir, name!, 'files', 'plugins', 'photo.png'), 'mine')
    m.site.publish('Aa', '3.0', plugin('aa', '3.0'))
    await next.renewAddons(ID)
    expect(await m.copies()).toHaveLength(2)
  })
})

it('the own server gets its version of a mod in the game too, right from its folder', async () => {
  const m = await setup()
  m.site.publish('Aa', '1.0', mod('aa', '1.0'))
  await m.install('Aa')
  const at: AddonServer = { dir: m.dir, version: GAME, kind: 'server-mod', mobs: false }, addons = new ServerAddons(m.site.client(), 50, undefined, LONG)
  const manifest = join(m.dir, 'mc-world-addons.json')
  await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('"downloads":1', '"downloads":1,"friends":true'))
  const own = await addons.fromCatalog(at)
  expect(own).toMatchObject([{ id: 'aa', version: '1.0', path: join(m.folder, 'aa-1.0.jar') }])
  const { JoinModFiles } = await import('../../src/adapters/minecraft/joinMods')
  const game = join(root, 'game'), files = new JoinModFiles(join(root, 'shelf'), { enabledFiles: async () => [] }, m.site.client(), () => game)
  await mkdir(join(game, 'mods'), { recursive: true })
  expect(await files.atHand(GAME, own)).toEqual([])
  await writeFile(join(game, 'mods', 'aa.jar'), mod('aa', '2.0'))
  const [hand] = await files.atHand(GAME, own)
  expect([hand?.version, Object.hasOwn(hand!, 'path'), await readdir(join(root, 'shelf'))]).toEqual(['1.0', false, [`${hand!.sha512}.jar`]])
})
