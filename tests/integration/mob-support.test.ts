import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { COPY, serverCopy } from '../../src/adapters/hosting/serverCopy'
import { MCW_MOB_PACK } from '../../src/adapters/hosting/mcwMobPack'
import { PAPER_PINS, ensurePaperServer } from '../../src/adapters/hosting/paperServer'
import { ownServerFiles } from '../../src/adapters/hosting/ownServerFiles'
import { freePort, spawnServer } from '../../src/adapters/hosting/serverProcess'
import { ServerAddons } from '../../src/adapters/hosting/serverAddons'
import { Modrinth } from '../../src/adapters/minecraft/modrinth'
import { FriendsService } from '../../src/core/services/FriendsService'
import type { FriendsDeps } from '../../src/core/services/FriendsService'
import { HostedServerController } from '../../src/core/services/HostedServer'
import type { ServerCopy } from '../../src/core/services/MobSupport'
import { OwnServerActions } from '../../src/core/services/OwnServerActions'
import { LauncherError } from '../../src/shared/errors'
import { DEFAULT_HOSTED_CONFIG, PAPER_VERSIONS } from '../../src/shared/friends'
import type { HostedConfig } from '../../src/shared/friends'
import { linkActionSchema } from '../../src/shared/linkActions'

const fixture = resolve('tests/fixtures/fake-server.mjs')
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
const ends: (() => Promise<unknown>)[] = []
afterEach(async () => { await Promise.all(ends.splice(0).map((end) => end())) })

const WORLD = { 'level.dat': 'the world of Steve', 'rules.dat': 'keep_inventory', 'region/r.0.0.mca': 'a house and a chest', 'playerdata/steve.dat': 'a sword', 'datapacks/house.zip': 'pack' }
/** A server made by 0.19 or 0.20. */
const VANILLA: HostedConfig = { ...DEFAULT_HOSTED_CONFIG, type: 'vanilla' }
const PACK = `mcw-mob-pack-${MCW_MOB_PACK.version}.jar`
const SAVED = { id: '11111111-2222-4333-8444-555555555555', name: 'Мир', code: 'ABCDEFGH', hostToken: 'token', owner: 'steve' }

async function setup(o: { config?: Partial<HostedConfig>; copy?: Partial<ServerCopy>; old?: boolean; paper?: string; world?: boolean; jar?: () => Promise<void> } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mcwl-mobs-')), dir = join(root, SAVED.id), config = { ...VANILLA, ...o.config }
  await mkdir(dir)
  if (o.world !== false) for (const [path, text] of Object.entries(WORLD)) { await mkdir(join(dir, 'world', path, '..'), { recursive: true }); await writeFile(join(dir, 'world', path), text) }
  await writeFile(join(dir, 'server.properties'), 'level-name=world\nmotd=Мир\nresource-pack=https\\://site.test/a.zip\n')
  if (o.paper) await writeFile(join(dir, 'fake-paper'), o.paper)
  const data = new Map<string, unknown>([o.old ? ['friends.hosted', { ...SAVED, config }] : ['friends.servers', [{ ...SAVED, config }]]])
  const sent: { t: string; mobPack?: boolean }[] = [], starts: string[] = []
  let copies = 0
  /** Another launcher over the same folder and settings: `launch` is what happens after the first one is closed or killed. */
  const launch = (copy: Partial<ServerCopy> = {}) => {
    const said: ((text: string) => void)[] = []
    // As `ensureServerJar`: a Paper server is Paper without mobs too.
    const paperNow = (config_: HostedConfig, features: readonly string[]) => config_.type === 'paper' || features.includes('mobs')
    const server = new HostedServerController({
      ensureJava: async () => ({ path: process.execPath, version: '25', major: 25, arch: 'arm64', source: 'managed' }),
      ensureJar: async (_dir, now, features) => {
        if (!paperNow(now, features)) return 'server.jar'
        await mkdir(join(dir, 'plugins'), { recursive: true })
        if (features.includes('mobs')) {
          await o.jar?.()
          await writeFile(join(dir, 'plugins', PACK), Buffer.from(MCW_MOB_PACK.base64, 'base64'))
        }
        await writeFile(join(dir, 'paper.jar'), 'jar')
        return 'paper.jar'
      },
      spawn: (_java, args, cwd) => {
        starts.push(args.includes('paper.jar') ? 'paper' : 'vanilla')
        const p = spawnServer(process.execPath, [fixture, ...args.filter((a) => !a.startsWith('-X') && !a.startsWith('-D'))], cwd)
        said.push((t) => p.write(`${t}\n`))
        return p
      },
      freePort, memoryMb: () => 1024, logger, stopTimeoutMs: 1500, commandTimeoutMs: 1000,
    })
    const friends = new FriendsService({
      store: { get: (k: string) => structuredClone(data.get(k)), set: (k: string, v: unknown) => void data.set(k, structuredClone(v)) }, server, serversDir: root, logger, addons: new ServerAddons(new Modrinth(async () => { throw new Error('offline') })),
      copy: { ...serverCopy, make: async (...a: Parameters<ServerCopy['make']>) => { copies++; return serverCopy.make(...a) }, ...copy },
      net: { send: async (m: { t: string }) => void sent.push(m), onEvent: () => () => undefined }, coordinator: { info: async () => ({}), remove: async () => undefined },
      nickname: () => 'Steve', account: () => 'steve', mobsPauseMs: 10, withAccountToken: () => null, onGameStopped: () => () => undefined, record: () => undefined,
    } as unknown as FriendsDeps)
    const actions = new OwnServerActions({ friends, server, files: ownServerFiles, download: async () => Buffer.alloc(0), siteOrigin: 'https://site.test', logger, pauseMs: 10 })
    ends.push(() => friends.shutdown())
    const act = (action: object) => actions.perform(SAVED.id, linkActionSchema.parse(action))
    return { friends, server, act, say: (text: string) => said.at(-1)!(text) }
  }
  const first = launch(o.copy)
  const until = async (done: () => boolean | Promise<boolean>) => { for (let i = 0; i < 300 && !(await done()); i++) await new Promise((r) => setTimeout(r, 20)); expect(await done()).toBe(true) }
  const ended = (m = first) => until(() => m.friends.mobSupport(SAVED.id).state !== 'working')
  const start = async (m = first) => { await m.friends.startServer(SAVED.id); await until(() => m.server.state().status === 'running') }
  const world = async (at = 'world') => Object.fromEntries(await Promise.all(Object.keys(WORLD).map(async (p) => [p, await readFile(join(dir, at, p), 'utf8').catch(() => null)])))
  const saved = () => (data.get('friends.servers') as Record<string, unknown>[])[0]!
  return { ...first, launch, dir, data, sent, starts, until, ended, start, world, saved, copies: () => copies }
}
const ENABLE = { kind: 'mobs.enable', then: 'running' }

/** The world, the settings and the folder are what they were, and Vanilla opens them. */
async function asBefore(m: Awaited<ReturnType<typeof setup>>, by: Pick<Awaited<ReturnType<typeof setup>>, 'friends' | 'server'> = m) {
  expect(await m.world()).toEqual(WORLD)
  expect(await readFile(join(m.dir, 'server.properties'), 'utf8')).toMatch(/resource-pack=https\\:\/\/site\.test\/a\.zip/)
  expect(m.saved()).toMatchObject(SAVED)
  expect(m.saved()['features'] ?? []).toEqual([])
  expect(m.saved()['change']).toBeUndefined()
  if (by.server.state().status !== 'running') await m.start(by as never)
  expect(m.starts.at(-1)).toBe('vanilla')
}

describe('support of mobs on a Vanilla server', () => {
  it.each([true, false])('changes a working server and opens it again (made by 0.19: %s)', async (old) => {
    const m = await setup({ old })
    await m.start()
    m.say('join Alex')
    await m.until(() => m.server.state().players.length === 1)
    // People play: their owner is asked separately, and nothing is touched before that.
    expect(await m.act(ENABLE)).toEqual({ ok: false, error: 'PLAYERS_ONLINE', message: 'Alex' })
    expect(await m.act({ kind: 'mobs.status' })).toEqual({ ok: true, value: { state: 'off' } })
    expect(m.server.state().status).toBe('running')
    expect(await m.act({ ...ENABLE, evenWithPlayers: true })).toMatchObject({ ok: true, value: { state: 'working' } })
    await m.ended()
    expect(await m.act({ kind: 'mobs.status' })).toEqual({ ok: true, value: { state: 'on' } })
    expect(m.friends.state().servers[0]).toMatchObject({ id: SAVED.id, name: 'Мир', code: 'ABCDEFGH', status: 'running', features: ['mobs'], config: VANILLA })
    expect(m.saved()).toMatchObject(SAVED)
    expect(m.starts).toEqual(['vanilla', 'paper'])
    expect(m.sent.filter((s) => s.t === 'host-start').map((s) => s.mobPack)).toEqual([false, true])
    // The copy is the world of before.
    expect(await m.world(`${COPY}/world`)).toEqual(WORLD)
    expect(await readFile(join(m.dir, COPY, 'server.properties'), 'utf8')).toMatch(/motd=Мир/)
    // Once more: nothing happens.
    expect(await m.act({ ...ENABLE, evenWithPlayers: true })).toEqual({ ok: true, value: { state: 'on' } })
    expect(m.copies()).toBe(1)
    // The next start is Paper again.
    await m.friends.stopServer(SAVED.id)
    await m.start()
    expect(m.starts).toEqual(['vanilla', 'paper', 'paper'])
  })

  it('leaves a stopped server stopped, as the site has promised', async () => {
    const m = await setup()
    expect(await m.act({ kind: 'mobs.enable', then: 'stopped' })).toMatchObject({ ok: true })
    await m.ended()
    expect(m.friends.state().servers[0]).toMatchObject({ status: 'stopped', features: ['mobs'] })
    expect(m.sent.filter((s) => s.t === 'host-start')).toEqual([])
  })

  it('a second request in the middle does not begin a second change, and other actions wait', async () => {
    const m = await setup()
    await m.act(ENABLE)
    expect(await m.act(ENABLE)).toMatchObject({ ok: true, value: { state: 'working' } })
    expect(await m.act({ kind: 'server.start' })).toMatchObject({ error: 'BUSY' })
    expect(await m.act({ kind: 'pack.set', pack: null })).toMatchObject({ error: 'BUSY' })
    await expect(m.friends.startServer(SAVED.id)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await expect(m.friends.updateServer(SAVED.id, DEFAULT_HOSTED_CONFIG)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await m.ended()
    expect(m.copies()).toBe(1)
    expect(m.starts).toEqual(['paper'])
  })

  it('works for a server that was never started', async () => {
    const m = await setup({ world: false })
    await m.act(ENABLE)
    await m.ended()
    expect(m.friends.mobSupport(SAVED.id)).toEqual({ state: 'on' })
  })

  it.each([{ type: 'fabric' as const }, { version: '26.4' }, { version: '1.21.1' }])('refuses %o and touches nothing', async (config) => {
    const m = await setup({ config })
    for (const action of [ENABLE, { kind: 'mobs.status' }, { kind: 'mob.list' }]) expect(await m.act(action)).toMatchObject({ error: 'MOBS_UNSUPPORTED' })
    expect(await readdir(m.dir)).toEqual(['server.properties', 'world'])
  })
})

describe('a change that fails', () => {
  const fail = (code: 'NETWORK_OFFLINE' | 'DISK_FULL') => async () => { throw new LauncherError(code) }
  it.each<[string, Parameters<typeof setup>[0] & object, string, boolean]>([
    ['there is no internet', { jar: fail('NETWORK_OFFLINE') }, 'DOWNLOAD_FAILED', true],
    ['the disk has no room for a copy', { copy: { space: async () => ({ need: 2, free: 1 }) } }, 'NO_SPACE', true],
    ['the disk fills up during the copy', { copy: { make: fail('DISK_FULL') } }, 'NO_SPACE', false],
    ['Paper stops in the middle of the world', { paper: 'half' }, 'START_FAILED', false],
    ['the plugins do not work', { paper: 'mute' }, 'START_FAILED', false],
  ])('%s: the old server works again', async (_name, options, reason, untouched) => {
    const m = await setup(options)
    await m.start()
    const before = m.server.state().port
    await m.act(ENABLE)
    await m.ended()
    expect(await m.act({ kind: 'mobs.status' })).toEqual({ ok: true, value: { state: 'off', failed: reason } })
    // It works without any action of the owner; before the copy it was not even stopped.
    await m.until(() => m.server.state().status === 'running')
    if (untouched) expect(m.server.state().port).toBe(before)
    await asBefore(m)
    if (options.paper) expect(await m.world(`${COPY}/world`)).toEqual(WORLD)
    // The owner may try again.
    await rm(join(m.dir, 'fake-paper'), { force: true })
    if (options.paper) {
      await m.act(ENABLE)
      await m.ended()
      expect(m.friends.mobSupport(SAVED.id)).toEqual({ state: 'on' })
    }
  })

  it('a stopped server stays stopped after a failure', async () => {
    const m = await setup({ paper: 'half' })
    await m.act({ kind: 'mobs.enable', then: 'stopped' })
    await m.ended()
    expect(m.friends.state().servers[0]!.status).toBe('stopped')
    await asBefore(m)
  })

  it.each(['files', 'copy', 'launch'] as const)('the owner stops the server at the step «%s»', async (at) => {
    let go!: () => void
    const gate = new Promise<void>((r) => (go = r))
    const m = await setup({ ...(at === 'files' ? { jar: () => gate } : {}), ...(at === 'copy' ? { copy: { make: async (...a) => { await gate; await serverCopy.make(...a) } } } : {}) })
    await m.start()
    await m.act(ENABLE)
    await m.until(() => { const now = m.friends.mobSupport(SAVED.id); return now.state === 'working' && now.step === at && (at !== 'launch' || m.starts.includes('paper')) })
    const stopped = m.friends.stopServer(SAVED.id)
    go()
    await stopped
    expect(m.friends.mobSupport(SAVED.id)).toEqual({ state: 'off', failed: 'CANCELLED' })
    expect(m.server.state().status).toBe('stopped')
    await asBefore(m)
  })

  it('a server removed in the middle does not come back', async () => {
    const m = await setup()
    await m.act(ENABLE)
    await m.friends.deleteServer(SAVED.id)
    expect(m.friends.state().servers).toEqual([])
    expect(m.server.isActive()).toBe(false)
    expect(await m.world()).toEqual(WORLD)
  })
})

/** These ask the system about a process. On Windows the first such question starts PowerShell and WMI, which alone can take seconds. */
const SLOW_QUERY = 30_000

describe('the launcher ends in the middle', () => {
  it.each(['files', 'copy', 'launch'] as const)('closed at the step «%s»: the next launch puts the world back', async (at) => {
    let go!: () => void
    const gate = new Promise<void>((r) => (go = r))
    const m = await setup({ ...(at === 'files' ? { jar: () => gate } : {}), ...(at === 'copy' ? { copy: { make: async (...a) => { await gate; await serverCopy.make(...a) } } } : {}) })
    await m.act(ENABLE)
    await m.until(() => { const now = m.friends.mobSupport(SAVED.id); return now.state === 'working' && now.step === at && (at !== 'launch' || m.starts.includes('paper')) })
    await m.friends.shutdown()
    go()
    await m.ended()
    expect(m.saved()['change']).toMatchObject({ step: at === 'launch' ? 'apply' : 'prepare' })
    const next = m.launch()
    next.friends.recover()
    await m.ended(next as never)
    expect(await next.act({ kind: 'mobs.status' })).toEqual({ ok: true, value: { state: 'off', failed: 'INTERRUPTED' } })
    await asBefore(m, next)
  }, SLOW_QUERY)

  it('killed while Paper was working: its process is ended before the world is touched', async () => {
    const m = await setup()
    const copy = await copyNow(m.dir)
    await writeFile(join(m.dir, 'world', 'level.dat'), 'paper:half')
    // `node … -jar paper.jar nogui` is what the process list shows for Paper.
    const stray = spawn(process.execPath, ['-e', 'setInterval(() => 0, 1000)', '--', '-jar', 'paper.jar', 'nogui'], { stdio: 'ignore' }), gone = new Promise((r) => stray.on('exit', r))
    m.data.set('friends.servers', [{ ...m.saved(), change: { step: 'apply', before: ['server.properties', 'world'], level: 'world', copy, pid: stray.pid } }])
    // Even without `recover`: a start puts the world back first.
    await m.friends.startServer(SAVED.id)
    await gone
    await m.until(() => m.server.state().status === 'running')
    await asBefore(m)
  }, SLOW_QUERY)

  it('a way back that fails keeps the world closed and is tried again', async () => {
    let broken = true
    const m = await setup({ paper: 'half', copy: { restore: async (...a) => { if (broken) throw new LauncherError('DISK_FULL'); await serverCopy.restore(...a) } } })
    await m.act({ kind: 'mobs.enable', then: 'stopped' })
    await m.ended()
    expect(m.friends.mobSupport(SAVED.id)).toEqual({ state: 'off', failed: 'START_FAILED', broken: true })
    await expect(m.friends.startServer(SAVED.id)).rejects.toMatchObject({ code: 'DISK_FULL' })
    expect(m.starts).toEqual(['paper'])
    broken = false
    await m.start()
    await asBefore(m)
  })

  it('without a complete copy nothing is removed', async () => {
    const m = await setup()
    await expect(serverCopy.restore(m.dir, 'world', { name: COPY, id: 'none' })).rejects.toThrow()
    const copy = await copyNow(m.dir)
    await expect(serverCopy.restore(m.dir, 'world', { ...copy, id: 'another' })).rejects.toMatchObject({ code: 'UNKNOWN' })
    await rm(join(m.dir, COPY, 'world', 'level.dat'))
    await expect(serverCopy.restore(m.dir, 'world', copy)).rejects.toMatchObject({ code: 'UNKNOWN' })
    expect(await m.world()).toEqual(WORLD)
  })

  it('keeps one copy, the latest', async () => {
    const m = await setup()
    await copyNow(m.dir)
    await writeFile(join(m.dir, 'world', 'level.dat'), 'later')
    const { name } = await copyNow(m.dir)
    expect((await readdir(m.dir)).filter((n) => n.startsWith('backup'))).toEqual([name])
    expect(await readFile(join(m.dir, name, 'world', 'level.dat'), 'utf8')).toBe('later')
    expect((await stat(join(m.dir, name, 'КАК ВЕРНУТЬ.txt'))).isFile()).toBe(true)
  })
})

async function copyNow(dir: string, level = 'world') {
  const place = await serverCopy.place(dir, level)
  await serverCopy.make(dir, level, place)
  return place
}
/** Every file of a folder with its text. */
async function all(root: string, at = ''): Promise<Record<string, string>> {
  const found: Record<string, string> = {}
  for (const e of await readdir(join(root, at), { withFileTypes: true })) Object.assign(found, e.isDirectory() ? { [`${at}${e.name}/`]: '', ...(await all(root, `${at}${e.name}/`)) } : { [at + e.name]: await readFile(join(root, at, e.name), 'utf8') })
  return found
}
const put = async (dir: string, files: Record<string, string>) => { for (const [path, text] of Object.entries(files)) { await mkdir(join(dir, path, '..'), { recursive: true }); await writeFile(join(dir, path), text) } }

describe('what the player keeps in the folder of the server', () => {
  const MINE = {
    'backup/world/level.dat': 'an old world', 'backup/note.txt': 'mine', 'backup.old/a.txt': 'old', 'backup.part/b.txt': 'part',
    'backup (MC World)/my.txt': 'the same name', 'Backup (mc world) 2/my.txt': 'other letters',
    'Plugins/my.jar': 'plugin', 'cache/c.txt': 'c', 'config/d.txt': 'd', 'libraries/e.txt': 'e', 'versions/f.txt': 'f', 'bukkit.yml': 'g', 'paper.jar.part': 'h',
  }
  const mine = async (dir: string) => { const now = await all(dir); return Object.fromEntries(Object.keys(MINE).map((k) => [k, now[k]])) }

  it.each(['good', 'half', 'mute'])('stays as it was, whatever the end is: %s', async (paper) => {
    const m = await setup(paper === 'good' ? {} : { paper })
    await put(m.dir, MINE)
    await m.act({ kind: 'mobs.enable', then: 'stopped' })
    await m.ended()
    expect(m.friends.mobSupport(SAVED.id).state).toBe(paper === 'good' ? 'on' : 'off')
    // Paper of the test writes bukkit.yml by itself, as the real one does.
    expect(await mine(m.dir)).toEqual({ ...MINE, 'bukkit.yml': 'made: by paper' })
    expect(await m.world(`${COPY} 3/world`)).toEqual(WORLD)
    if (paper !== 'good') await asBefore(m)
  })

  it('a new copy does not take away an earlier one with something of the player inside', async () => {
    const m = await setup()
    const first = await copyNow(m.dir)
    await writeFile(join(m.dir, first.name, 'photo.png'), 'mine')
    const second = await copyNow(m.dir)
    await writeFile(join(m.dir, second.name, 'world', 'house.schem'), 'mine')
    const third = await copyNow(m.dir)
    expect((await readdir(m.dir)).filter((n) => n.startsWith('backup')).sort()).toEqual([first.name, second.name, third.name].sort())
    // A copy of another server, put here by hand, is not ours to remove either.
    await writeFile(join(m.dir, third.name, 'copy.json'), JSON.stringify({ madeBy: 'mc-world-launcher', server: 'another', id: 'x', complete: true, entries: [] }))
    await copyNow(m.dir)
    expect(existsSync(join(m.dir, third.name))).toBe(true)
  })

  it('an unfinished copy goes away, a complete one and a folder of the player do not', async () => {
    const m = await setup(), place = await serverCopy.place(m.dir, 'world')
    await put(m.dir, { [`${place.name}/mine.txt`]: 'mine' })
    await expect(serverCopy.make(m.dir, 'world', place)).rejects.toMatchObject({ code: 'EEXIST' })
    await serverCopy.discard(m.dir, place)
    expect(await readFile(join(m.dir, place.name, 'mine.txt'), 'utf8')).toBe('mine')
    const done = await copyNow(m.dir)
    await serverCopy.discard(m.dir, done)
    expect(existsSync(join(m.dir, done.name))).toBe(true)
    const note = JSON.parse(await readFile(join(m.dir, done.name, 'copy.json'), 'utf8')) as object
    await writeFile(join(m.dir, done.name, 'copy.json'), JSON.stringify({ ...note, complete: false }))
    await serverCopy.discard(m.dir, done)
    expect(existsSync(join(m.dir, done.name))).toBe(false)
  })
})

describe('support of mobs on a Paper server', () => {
  /** A Paper server that has already worked: its world is of Paper, and the player keeps plugins of their own. */
  const MINE = { 'paper.jar': 'jar', 'plugins/mine.jar': 'mine', 'plugins/bStats/config.yml': 'enabled: true', 'libraries/a.jar': 'library', 'bukkit.yml': 'made: by paper' }
  const paperServer = async (o: Parameters<typeof setup>[0] = {}) => {
    const m = await setup({ config: { type: 'paper' }, ...o })
    await put(m.dir, { ...MINE, 'world/level.dat': 'paper:the world of Steve' })
    return { ...m, was: await all(join(m.dir, 'world')), plugins: () => all(join(m.dir, 'plugins')) }
  }

  it('is Paper from its first start and gets no plugins until its owner asks for mobs', async () => {
    const m = await setup({ config: { type: 'paper' }, world: false })
    await m.start()
    expect(m.starts).toEqual(['paper'])
    expect(await readdir(join(m.dir, 'plugins'))).toEqual([])
    expect(await m.act({ kind: 'mobs.status' })).toEqual({ ok: true, value: { state: 'off' } })
    expect(m.friends.linkServers()).toMatchObject([{ type: 'paper', features: [] }])
    expect(JSON.parse(await readFile(join(m.dir, 'fake-args.json'), 'utf8'))).toEqual(['-jar', 'paper.jar', 'nogui'])
  })

  it('gets the plugins after a copy, and its world is not changed', async () => {
    const asked: boolean[] = [], m = await paperServer({ copy: { space: async (_dir, _level, paper) => { asked.push(paper); return { need: 1, free: 2 } } } })
    await m.start()
    expect(await m.act(ENABLE)).toMatchObject({ ok: true, value: { state: 'working' } })
    await m.ended()
    expect(m.friends.state().servers[0]).toMatchObject({ status: 'running', features: ['mobs'], config: { type: 'paper' } })
    expect(m.starts).toEqual(['paper', 'paper'])
    expect(await all(join(m.dir, 'world'))).toEqual(m.was)
    expect(await all(join(m.dir, COPY, 'world'))).toEqual(m.was)
    expect(Object.keys(await m.plugins())).toContain(PACK)
    // Paper and its libraries are here already.
    expect(asked).toEqual([true])
  })

  it.each<[string, Parameters<typeof setup>[0] & object, string]>([
    ['the download breaks', { jar: async () => { throw new LauncherError('NETWORK_OFFLINE') } }, 'DOWNLOAD_FAILED'],
    ['the copy breaks', { copy: { make: async () => { throw new LauncherError('DISK_FULL') } } }, 'NO_SPACE'],
    ['the plugins do not work', { paper: 'mute' }, 'START_FAILED'],
  ])('%s: the world, the plugins and the server are what they were', async (_name, options, reason) => {
    const m = await paperServer(options)
    await m.start()
    const before = await m.plugins()
    await m.act(ENABLE)
    await m.ended()
    expect(await m.act({ kind: 'mobs.status' })).toEqual({ ok: true, value: { state: 'off', failed: reason } })
    await m.until(() => m.server.state().status === 'running')
    expect(await m.plugins()).toEqual(before)
    expect(existsSync(join(m.dir, 'paper.jar'))).toBe(true)
    expect(await all(join(m.dir, 'world'))).toEqual(m.was)
    expect(m.saved()['features'] ?? []).toEqual([])
    expect(m.saved()['change']).toBeUndefined()
  })

  it('a launcher closed in the middle leaves no plugins behind', async () => {
    const m = await paperServer(), before = await m.plugins()
    await m.act(ENABLE)
    await m.until(() => m.starts.includes('paper'))
    await m.friends.shutdown()
    await m.ended()
    expect(Object.keys(await m.plugins())).toContain(PACK)
    const next = m.launch()
    next.friends.recover()
    await m.ended(next as never)
    expect(await m.plugins()).toEqual(before)
    expect(await all(join(m.dir, 'world'))).toEqual(m.was)
  })
})

describe('the name of the world', () => {
  const LEVELS = ['backup', 'Backup', 'BACKUP', 'backup.old', 'backup.part', 'plugins', 'Cache', 'copy.json', 'Мой мир']
  it.each(LEVELS.flatMap((level) => [[level, 'good'], [level, 'half']]))('«%s» is not mixed up with the copy (%s)', async (level, paper) => {
    const m = await setup({ world: false, ...(paper === 'half' ? { paper } : {}) })
    await writeFile(join(m.dir, 'server.properties'), `level-name=${level}\n`)
    await put(join(m.dir, level), WORLD)
    // The server of the test changes only `world`: what a real Paper would do with this one happens here.
    if (paper === 'half') {
      const place = await copyNow(m.dir, level)
      await rm(join(m.dir, level, 'region'), { recursive: true })
      await writeFile(join(m.dir, level, 'level.dat'), 'paper:half')
      m.data.set('friends.servers', [{ ...m.data.get('friends.hosted') as object, ...SAVED, config: VANILLA, change: { step: 'apply', before: await readdir(m.dir), level, copy: place } }])
      m.friends.recover()
    } else await m.act({ kind: 'mobs.enable', then: 'stopped' })
    await m.ended()
    expect(await m.world(level)).toEqual(WORLD)
    expect(await m.world(`${COPY}/world`)).toEqual(WORLD)
  })

  it.each(['..', '.', '', '../other', 'backup (MC World)', 'BACKUP (mc world)', 'backup (MC World)/world', 'backup (MC World) 7', '../../etc'])('«%s» is refused before anything is touched', async (level) => {
    const m = await setup(), was = await all(m.dir), place = { name: COPY, id: 'x' }
    await expect(serverCopy.place(m.dir, level)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(serverCopy.make(m.dir, level, place)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(serverCopy.restore(m.dir, level, place)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(await all(m.dir)).toEqual(was)
    if (!level) return
    await writeFile(join(m.dir, 'server.properties'), `level-name=${level}\n`)
    await m.act({ kind: 'mobs.enable', then: 'stopped' })
    await m.ended()
    expect(m.friends.mobSupport(SAVED.id).state).toBe('off')
    expect(await all(m.dir)).toEqual({ ...was, 'server.properties': `level-name=${level}\n` })
  })

  it('a world in a folder of a folder is copied and put back', async () => {
    const m = await setup({ world: false }), level = 'worlds/backup'
    await put(join(m.dir, level), WORLD)
    const place = await copyNow(m.dir, level)
    await writeFile(join(m.dir, level, 'level.dat'), 'changed')
    await serverCopy.restore(m.dir, level, place)
    expect(await m.world(level)).toEqual(WORLD)
  })
})

describe('the files of Paper', () => {
  const none = (async () => { throw new Error('no internet in tests') }) as unknown as typeof fetch
  const pack = PACK, signal = new AbortController().signal

  it('takes back only its own files and leaves everything else in the same folders', async () => {
    const m = await setup()
    await put(m.dir, { 'paper.jar': 'Paper of the player', 'plugins/mine.jar': 'mine', 'plugins/bettermodel-3.7.0-paper.jar': 'not the pinned one', 'plugins/bStats/config.yml': 'enabled: true' })
    const was = await all(m.dir)
    await writeFile(join(m.dir, 'plugins', pack), Buffer.from(MCW_MOB_PACK.base64, 'base64'))
    await serverCopy.clean(m.dir, ['world', 'server.properties'])
    expect(await all(m.dir)).toEqual(was)
    // The same folder was there before, in other letters: nothing in it is touched.
    await writeFile(join(m.dir, 'plugins', pack), Buffer.from(MCW_MOB_PACK.base64, 'base64'))
    await serverCopy.clean(m.dir, ['Plugins'])
    expect(existsSync(join(m.dir, 'plugins', pack))).toBe(true)
  })

  it('a build and a plugin that were moved aside get their names back after a failure', async () => {
    const m = await setup()
    await put(m.dir, { 'paper.jar': 'mine', 'paper.jar.disabled': 'an earlier one', 'plugins/bettermodel-3.6.0.jar': 'older', 'plugins/other.jar': 'other' })
    const was = await all(m.dir), before = await serverCopy.names(m.dir)
    await rename(join(m.dir, 'paper.jar'), join(m.dir, 'paper.jar.2.disabled'))
    await rename(join(m.dir, 'plugins', 'bettermodel-3.6.0.jar'), join(m.dir, 'plugins', 'bettermodel-3.6.0.jar.disabled'))
    await writeFile(join(m.dir, 'plugins', pack), Buffer.from(MCW_MOB_PACK.base64, 'base64'))
    await serverCopy.clean(m.dir, before)
    expect(await all(m.dir)).toEqual(was)
  })

  it('is pinned for every version a Paper server can be made for, and only for them', async () => {
    expect(Object.keys(PAPER_PINS)).toEqual(PAPER_VERSIONS)
    for (const { url, sha256 } of Object.values(PAPER_PINS)) expect(url).toMatch(new RegExp(`^https://fill-data\\.papermc\\.io/v1/objects/${sha256}/paper-`))
    const m = await setup()
    for (const [version, mobs] of [['26.4', false], ['1.21.1', true]] as const) await expect(ensurePaperServer(m.dir, version, mobs, () => undefined, signal, none)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('a Paper of the player is moved aside, not written over', async () => {
    const m = await setup()
    await put(m.dir, { 'paper.jar': 'mine', 'paper.jar.disabled': 'an earlier one' })
    await expect(ensurePaperServer(m.dir, '26.3', true, () => undefined, signal, none)).rejects.toMatchObject({ code: 'NETWORK_OFFLINE' })
    expect(await readFile(join(m.dir, 'paper.jar.2.disabled'), 'utf8')).toBe('mine')
    expect(await readFile(join(m.dir, 'paper.jar.disabled'), 'utf8')).toBe('an earlier one')
  })
})
