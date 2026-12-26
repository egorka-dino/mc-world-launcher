import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { serverCopy } from '../../src/adapters/hosting/serverCopy'
import { ownServerFiles } from '../../src/adapters/hosting/ownServerFiles'
import { freePort, spawnServer } from '../../src/adapters/hosting/serverProcess'
import { FriendsService } from '../../src/core/services/FriendsService'
import type { FriendsDeps } from '../../src/core/services/FriendsService'
import { HostedServerController } from '../../src/core/services/HostedServer'
import type { ServerCopy } from '../../src/core/services/MobSupport'
import { OwnServerActions } from '../../src/core/services/OwnServerActions'
import { LauncherError } from '../../src/shared/errors'
import { DEFAULT_HOSTED_CONFIG } from '../../src/shared/friends'
import type { HostedConfig } from '../../src/shared/friends'
import { linkActionSchema } from '../../src/shared/linkActions'

const fixture = resolve('tests/fixtures/fake-server.mjs')
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
const ends: (() => Promise<unknown>)[] = []
afterEach(async () => { await Promise.all(ends.splice(0).map((end) => end())) })

const WORLD = { 'level.dat': 'the world of Steve', 'rules.dat': 'keep_inventory', 'region/r.0.0.mca': 'a house and a chest', 'playerdata/steve.dat': 'a sword', 'datapacks/house.zip': 'pack' }
const SAVED = { id: '11111111-2222-4333-8444-555555555555', name: 'Мир', code: 'ABCDEFGH', hostToken: 'token', owner: 'steve' }

async function setup(o: { config?: Partial<HostedConfig>; copy?: Partial<ServerCopy>; old?: boolean; paper?: string; world?: boolean; jar?: () => Promise<void> } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mcwl-mobs-')), dir = join(root, SAVED.id), config = { ...DEFAULT_HOSTED_CONFIG, ...o.config }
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
    const server = new HostedServerController({
      ensureJava: async () => ({ path: process.execPath, version: '25', major: 25, arch: 'arm64', source: 'managed' }),
      ensureJar: async (_dir, _config, features) => {
        if (!features.includes('mobs')) return 'server.jar'
        await o.jar?.()
        await mkdir(join(dir, 'plugins'), { recursive: true })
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
      store: { get: (k: string) => structuredClone(data.get(k)), set: (k: string, v: unknown) => void data.set(k, structuredClone(v)) }, server, serversDir: root, logger,
      copy: { ...serverCopy, make: async (...a: [string, string]) => { copies++; return serverCopy.make(...a) }, ...copy },
      net: { send: async (m: { t: string }) => void sent.push(m), onEvent: () => () => undefined }, coordinator: { info: async () => ({}), remove: async () => undefined },
      nickname: () => 'Steve', account: () => 'steve', withAccountToken: () => null, onGameStopped: () => () => undefined, record: () => undefined,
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
  for (const name of ['paper.jar', 'plugins', 'bukkit.yml', 'backup.part']) expect(existsSync(join(m.dir, name)), name).toBe(false)
  expect(m.saved()).toMatchObject(SAVED)
  expect(m.saved()['features'] ?? []).toEqual([])
  expect(m.saved()['change']).toBeUndefined()
  if (by.server.state().status !== 'running') await m.start(by as never)
  expect(m.starts.at(-1)).toBe('vanilla')
}

describe('support of mobs on an ordinary server', () => {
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
    expect(m.friends.state().servers[0]).toMatchObject({ id: SAVED.id, name: 'Мир', code: 'ABCDEFGH', status: 'running', features: ['mobs'], config: DEFAULT_HOSTED_CONFIG })
    expect(m.saved()).toMatchObject(SAVED)
    expect(m.starts).toEqual(['vanilla', 'paper'])
    expect(m.sent.filter((s) => s.t === 'host-start').map((s) => s.mobPack)).toEqual([false, true])
    // The copy is the world of before.
    expect(await m.world('backup/world')).toEqual(WORLD)
    expect(await readFile(join(m.dir, 'backup', 'server.properties'), 'utf8')).toMatch(/motd=Мир/)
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
    if (options.paper) expect(await m.world('backup/world')).toEqual(WORLD)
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
  })

  it('killed while Paper was working: its process is ended before the world is touched', async () => {
    const m = await setup()
    await serverCopy.make(m.dir, 'world')
    await writeFile(join(m.dir, 'world', 'level.dat'), 'paper:half')
    // `node … -jar paper.jar nogui` is what the process list shows for Paper.
    const stray = spawn(process.execPath, ['-e', 'setInterval(() => 0, 1000)', '--', '-jar', 'paper.jar', 'nogui'], { stdio: 'ignore' }), gone = new Promise((r) => stray.on('exit', r))
    m.data.set('friends.servers', [{ ...m.saved(), change: { step: 'apply', before: ['server.properties', 'world'], level: 'world', pid: stray.pid } }])
    // Even without `recover`: a start puts the world back first.
    await m.friends.startServer(SAVED.id)
    await gone
    await m.until(() => m.server.state().status === 'running')
    await asBefore(m)
  })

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
    await expect(serverCopy.restore(m.dir, 'world')).rejects.toThrow()
    await serverCopy.make(m.dir, 'world')
    await rm(join(m.dir, 'backup', 'world'), { recursive: true })
    await expect(serverCopy.restore(m.dir, 'world')).rejects.toMatchObject({ code: 'UNKNOWN' })
    expect(await m.world()).toEqual(WORLD)
  })

  it('keeps one copy, the latest', async () => {
    const m = await setup()
    await serverCopy.make(m.dir, 'world')
    await writeFile(join(m.dir, 'world', 'level.dat'), 'later')
    await serverCopy.make(m.dir, 'world')
    expect(await readFile(join(m.dir, 'backup', 'world', 'level.dat'), 'utf8')).toBe('later')
    expect((await readdir(m.dir)).filter((n) => n.startsWith('backup'))).toEqual(['backup'])
    expect((await stat(join(m.dir, 'backup', 'КАК ВЕРНУТЬ.txt'))).isFile()).toBe(true)
  })
})
