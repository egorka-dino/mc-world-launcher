import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConfigFiles } from '../../src/adapters/config/configFiles'
import { MCW_MOB_PACK } from '../../src/adapters/hosting/mcwMobPack'
import { MOB_PLUGINS } from '../../src/adapters/hosting/paperServer'
import { ServerAddons } from '../../src/adapters/hosting/serverAddons'
import { serverCopy } from '../../src/adapters/hosting/serverCopy'
import { freePort, spawnServer } from '../../src/adapters/hosting/serverProcess'
import { Modrinth } from '../../src/adapters/minecraft/modrinth'
import { FriendsService } from '../../src/core/services/FriendsService'
import type { FriendsDeps } from '../../src/core/services/FriendsService'
import { HostedServerController } from '../../src/core/services/HostedServer'
import type { HostedConfig, HostedFeature } from '../../src/shared/friends'
import { DEFAULT_HOSTED_CONFIG } from '../../src/shared/friends'
import type { SourceKind } from '../../src/shared/mods'
import { modJar, pluginJar } from '../helpers/jars'

const fixture = resolve('tests/fixtures/fake-server.mjs')
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
const ends: (() => Promise<unknown>)[] = []
afterEach(async () => { await Promise.all(ends.splice(0).map((end) => end())) })

interface Project { jar: Buffer; needs?: { id?: string; version?: string; type?: string }[]; loaders?: string[]; client?: string; server?: string; file?: string; broken?: boolean }
const PACK = `mcw-mob-pack-${MCW_MOB_PACK.version}.jar`
const packBytes = () => Buffer.from(MCW_MOB_PACK.base64, 'base64')

/** Modrinth with these projects; the version of the project `X` is `Xv1`. */
function modrinth(projects: Record<string, Project>) {
  const asked: string[] = []
  const version = (id: string, p: Project) => ({
    id: `${id}v1`, project_id: id, version_number: '1.0', version_type: 'release', date_published: '2026-12-01T10:00:00Z', game_versions: ['26.3'], loaders: p.loaders ?? ['paper'],
    dependencies: (p.needs ?? []).map((n) => ({ dependency_type: n.type ?? 'required', project_id: n.id ?? null, version_id: n.version ?? null })),
    files: [{ url: `https://cdn.modrinth.com/${id}.jar`, filename: p.file ?? `${id}.jar`, size: p.jar.length, primary: true, hashes: { sha512: createHash('sha512').update(p.jar).digest('hex') } }],
  })
  const source = new Modrinth(async (input) => {
    const url = new URL(String(input)), [, , what, id = '', tail] = url.pathname.split('/')
    asked.push(url.pathname)
    if (url.hostname === 'cdn.modrinth.com') {
      const p = projects[url.pathname.slice(1, -4)]!
      return new Response(p.broken ? Buffer.alloc(p.jar.length) : p.jar)
    }
    if (what === 'version') return Response.json(version(id.replace(/v\d+$/, ''), projects[id.replace(/v\d+$/, '')]!))
    const p = projects[id]
    if (!p) return new Response(null, { status: 404 })
    if (tail !== 'version') return Response.json({ title: `Проект ${id}`, description: id, downloads: 1, icon_url: null, client_side: p.client ?? 'optional', server_side: p.server ?? 'required' })
    const loaders = JSON.parse(url.searchParams.get('loaders')!) as string[]
    return Response.json((p.loaders ?? ['paper']).some((l) => loaders.includes(l)) ? [version(id, p)] : [])
  })
  return { source, asked }
}

async function setup(projects: Record<string, Project> = {}, o: { type?: HostedConfig['type']; features?: HostedFeature[]; servers?: number; retryMs?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mcwl-addons-')), config = { ...DEFAULT_HOSTED_CONFIG, type: o.type ?? 'paper' }, { source, asked } = modrinth(projects)
  const ids = Array.from({ length: o.servers ?? 1 }, (_, i) => `srv${i}`), folder = config.type === 'fabric' ? 'mods' : 'plugins'
  for (const id of ids) { await mkdir(join(root, id)); await writeFile(join(root, id, 'server.properties'), 'level-name=world\n') }
  const data = new Map<string, unknown>([['friends.servers', ids.map((id) => ({ id, name: id, config, code: 'ABCDEFGH', hostToken: 't', features: o.features ?? [] }))]])
  let mute = false
  const launch = () => {
    const server = new HostedServerController({
      ensureJava: async () => ({ path: process.execPath, version: '25', major: 25, arch: 'arm64', source: 'managed' }),
      ensureJar: async (dir, _config, features) => {
        if (features.includes('mobs')) { await mkdir(join(dir, 'plugins'), { recursive: true }); await writeFile(join(dir, 'plugins', PACK), packBytes()) }
        if (mute) await writeFile(join(dir, 'fake-paper'), 'mute')
        return config.type === 'fabric' ? 'server.jar' : 'paper.jar'
      },
      spawn: (_java, args, cwd) => spawnServer(process.execPath, [fixture, ...args.filter((a) => !a.startsWith('-X') && !a.startsWith('-D'))], cwd),
      freePort, memoryMb: () => 1024, logger, stopTimeoutMs: 1500, commandTimeoutMs: 1000,
    })
    const friends = new FriendsService({
      store: { get: (k: string) => structuredClone(data.get(k)), set: (k: string, v: unknown) => void data.set(k, structuredClone(v)) }, server, serversDir: root, logger, copy: serverCopy,
      addons: new ServerAddons(source, o.retryMs ?? 50), net: { send: async () => undefined, onEvent: () => () => undefined }, coordinator: { info: async () => ({}) },
      nickname: () => 'Steve', account: () => null, withAccountToken: () => null, onGameStopped: () => () => undefined, record: () => undefined, mobsPauseMs: 10,
    } as unknown as FriendsDeps)
    ends.push(() => friends.shutdown())
    return { server, friends }
  }
  const { server, friends } = launch()
  const dir = join(root, 'srv0'), at = (...parts: string[]) => join(dir, folder, ...parts)
  const until = async (done: () => boolean | Promise<boolean>) => { for (let i = 0; i < 300 && !(await done()); i++) await new Promise((r) => setTimeout(r, 15)); expect(await done()).toBe(true) }
  const state = (id = 'srv0') => friends.state().servers.find((s) => s.id === id)!
  return {
    root, dir, at, server, friends, data, asked, until, state, launch,
    files: async (id = 'srv0') => (await readdir(join(root, id, folder)).catch(() => [])).sort(),
    list: async (id = 'srv0') => Object.fromEntries((await friends.addons(id)).map((a) => [a.file, `${a.source}${a.enabled ? '' : ' off'}`])),
    put: async (name: string, bytes: Buffer) => { await mkdir(at(), { recursive: true }); await writeFile(at(name), bytes) },
    jar: async (name: string, bytes: Buffer) => { await mkdir(join(root, 'home'), { recursive: true }); await writeFile(join(root, 'home', name), bytes); return join(root, 'home', name) },
    install: (project: string, id = 'srv0') => friends.changeAddon(id, { action: 'install', project }),
    act: (action: 'enable' | 'disable' | 'remove', file: string) => friends.changeAddon('srv0', { action, file }),
    start: async () => { await friends.startServer('srv0'); await until(() => ['running', 'error'].includes(server.state().status)) },
    mute: () => { mute = true },
  }
}
const BASE = { jar: pluginJar('Base') }, WITH_BASE = { Top: { jar: pluginJar('Top', 'depend: [Base]\n'), needs: [{ id: 'Base' }] }, Base: BASE }

describe('plugins and mods of an own server', () => {
  it('installs with what is required, keeps a list for every server, and protects what others need', async () => {
    const m = await setup(WITH_BASE, { servers: 2 })
    await m.install('Top')
    expect(await m.list()).toEqual({ 'Base.jar': 'modrinth', 'Top.jar': 'modrinth' })
    expect([await m.files(), await m.files('srv1'), await m.list('srv1')]).toEqual([['Base.jar', 'Top.jar'], [], {}])
    expect([m.state().addons, m.state('srv1').addons]).toEqual([{ count: 2, restart: false, busy: false }, { count: 0, restart: false, busy: false }])
    for (const action of ['disable', 'remove'] as const) await expect(m.act(action, 'Base.jar')).rejects.toMatchObject({ code: 'MOD_DEPENDENCY', params: { name: 'Проект Top' } })
    await m.act('disable', 'Top.jar')
    await m.act('disable', 'Base.jar')
    expect(await m.files()).toEqual(['Base.jar.disabled', 'Top.jar.disabled'])
    // Turned on together with what it needs, and nothing is downloaded again.
    m.asked.length = 0
    await m.act('enable', 'Top.jar.disabled')
    expect([await m.files(), m.asked]).toEqual([['Base.jar', 'Top.jar'], []])
    await m.act('remove', 'Top.jar')
    expect(await m.files()).toEqual(['Base.jar'])
    // Settings of a plugin and the stage are not left or lost by the way.
    expect(existsSync(join(m.dir, '.mc-world-addons'))).toBe(false)
  })

  it('leaves nothing of an installation that failed in the middle', async () => {
    const m = await setup({ ...WITH_BASE, Base: { ...BASE, broken: true }, Wrong: { jar: modJar('wrong') }, Lost: { jar: pluginJar('Lost'), needs: [{ id: 'Nowhere' }] } })
    await expect(m.install('Top')).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })
    await expect(m.install('Wrong')).rejects.toMatchObject({ code: 'MOD_UNAVAILABLE' })
    await expect(m.install('Lost')).rejects.toBeTruthy()
    expect([await m.files(), await m.list(), existsSync(join(m.dir, '.mc-world-addons'))]).toEqual([[], {}, false])
    expect(m.state().addons).toEqual({ count: 0, restart: false, busy: false })
  })

  it('refuses incompatible ones and skips the needs of other loaders in a shared file', async () => {
    const m = await setup({
      A: { jar: pluginJar('A') }, B: { jar: pluginJar('B'), needs: [{ id: 'A', type: 'incompatible' }] },
      Shared: { jar: pluginJar('Shared'), loaders: ['fabric', 'paper'], needs: [{ id: 'FabricApi' }, { id: 'A' }] }, FabricApi: { jar: modJar('fabric-api'), loaders: ['fabric'] },
    })
    await m.install('A')
    await expect(m.install('B')).rejects.toMatchObject({ code: 'MOD_DEPENDENCY', params: { name: 'Проект A' } })
    await m.install('Shared')
    expect(await m.files()).toEqual(['A.jar', 'Shared.jar'])
    // The need of another loader does not come back when it is turned on again.
    await m.act('disable', 'Shared.jar')
    await m.act('enable', 'Shared.jar.disabled')
    expect(await m.files()).toEqual(['A.jar', 'Shared.jar'])
  })

  it('never removes or writes over what the owner has put into the folder', async () => {
    const m = await setup({ ...WITH_BASE, Mine: { jar: pluginJar('Another'), file: 'mine.jar' } })
    await m.put('mine.jar', pluginJar('Mine'))
    await m.put('my-base.jar', pluginJar('Base', 'description: my own\n'))
    await m.put('notes.txt', Buffer.from('text'))
    expect(await m.list()).toEqual({ 'mine.jar': 'own', 'my-base.jar': 'own' })
    await expect(m.act('remove', 'mine.jar')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    // The same name goes to another file, and what is required is already here.
    await m.install('Mine')
    await m.install('Top')
    expect(await m.files()).toEqual(['Top.jar', 'mine-2.jar', 'mine.jar', 'my-base.jar', 'notes.txt'])
    await expect(m.install('Base')).rejects.toMatchObject({ code: 'ADDON_DUPLICATE', params: { name: 'Base' } })
    // It can be turned off, that loses nothing.
    await m.act('disable', 'mine.jar')
    expect((await readFile(m.at('mine.jar.disabled'))).equals(pluginJar('Mine'))).toBe(true)
    // The owner puts another file in place of one from the catalog: it is theirs now.
    await writeFile(m.at('Top.jar'), pluginJar('Mine2'))
    expect((await m.list())['Top.jar']).toBe('own')
  })

  it('marks mods that friends need and does not take those that only the game loads', async () => {
    const m = await setup({
      Blocks: { jar: modJar('blocks', { depends: { minecraft: '*', nothere: '*' } }), loaders: ['fabric'], client: 'required', needs: [{ id: 'Hud' }] },
      Hud: { jar: modJar('hud', { environment: 'client' }), loaders: ['fabric'] },
    }, { type: 'fabric' })
    await m.install('Blocks')
    expect(await m.friends.addons('srv0')).toMatchObject([{ file: 'Blocks.jar', friends: true, missing: ['nothere'] }])
    await expect(m.install('Hud')).rejects.toMatchObject({ code: 'MOD_UNAVAILABLE' })
    expect(await m.files()).toEqual(['Blocks.jar'])
  })
})

describe('a JAR from this computer', () => {
  it('is checked and stays inside the folder whatever it is called', async () => {
    const m = await setup({}, { type: 'fabric' })
    const add = async (name: string, bytes: Buffer) => m.friends.addAddon('srv0', await m.jar(name, bytes))
    for (const [name, bytes] of [['plugin.jar', pluginJar('P')], ['hud.jar', modJar('hud', { environment: 'client' })], ['text.jar', Buffer.from('text')]] as const) {
      await expect(add(name, bytes)).rejects.toMatchObject({ code: 'ADDON_INVALID' })
    }
    await add('Мой мод.jar', modJar('one'))
    await add('.hidden.jar', modJar('two'))
    if (process.platform !== 'win32') await add('..\\..\\evil.jar', modJar('three'))
    await expect(add('copy.jar', modJar('one'))).rejects.toMatchObject({ code: 'ADDON_DUPLICATE' })
    await expect(add('newer.jar', modJar('one', { version: '2.0' }))).rejects.toMatchObject({ code: 'ADDON_DUPLICATE', params: { name: 'Мод one' } })
    expect((await m.files()).every((name) => ['Мой мод.jar', 'addon-two.jar', 'evil.jar'].includes(name.normalize('NFC')))).toBe(true)
    expect(Object.values(await m.list())).toContain('file')
    // What the launcher has copied it may also remove.
    await m.act('remove', 'addon-two.jar')
    expect(await m.files()).not.toContain('addon-two.jar')
  })

  it.skipIf(process.platform === 'win32')('does not go through links', async () => {
    const m = await setup(WITH_BASE), jar = await m.jar('real.jar', pluginJar('Real')), outside = join(m.root, 'outside')
    await symlink(jar, join(m.root, 'home', 'link.jar'))
    await expect(m.friends.addAddon('srv0', join(m.root, 'home', 'link.jar'))).rejects.toMatchObject({ code: 'ADDON_INVALID' })
    await mkdir(outside)
    await symlink(outside, m.at())
    await expect(m.friends.addAddon('srv0', jar)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(m.install('Base')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(await readdir(outside)).toEqual([])
  })

  it('a list written by somebody else leads nowhere', async () => {
    const m = await setup(), hash = createHash('sha512').update(pluginJar('X')).digest('hex')
    await m.put('x.jar', pluginJar('X'))
    await writeFile(join(m.dir, 'outside.jar'), pluginJar('X'))
    for (const change of [{ staged: false, from: '../outside.jar', hash, to: null }, { staged: false, from: 'x.jar', hash, to: '../../x.jar' }]) {
      await writeFile(join(m.dir, 'mc-world-addons.json'), JSON.stringify({ items: [{ hash, file: 'x.jar' }], changes: [change] }))
      expect(await m.list()).toEqual({ 'x.jar': 'own' })
      await m.start()
      await m.friends.stopServer('srv0')
      expect([existsSync(join(m.dir, 'outside.jar')), await m.files()]).toEqual([true, ['x.jar']])
    }
  })
})

describe('changes while the server works', () => {
  it('new settings of a working server wait for the restart, which only the owner makes', async () => {
    const m = await setup(), configs = new ConfigFiles(join(m.root, 'previous')), path = 'plugins/Mine/config.yml'
    await m.put('mine.jar', pluginJar('Mine'))
    await mkdir(m.at('Mine'))
    await writeFile(m.at('Mine', 'config.yml'), 'a: 1\n')
    const save = async (text: string) => {
      const { revision } = await configs.read(await m.friends.configs('srv0'), path)
      return m.friends.editConfigs('srv0', revision, (place) => configs.save(place, path, text, revision, false))
    }
    expect((await configs.list(await m.friends.configs('srv0')))[0]).toMatchObject({ path, owner: 'mine.jar' })
    await save('a: 2\n')
    expect(m.state().addons?.restart).toBe(false)
    await m.start()
    await save('a: 2\n')
    expect(m.state().addons?.restart).toBe(false)
    await save('a: 3\n')
    expect([m.state().addons?.restart, m.state().status]).toEqual([true, 'running'])
    await m.friends.restartServer('srv0')
    await m.until(() => m.state().status === 'running')
    expect(m.state().addons?.restart).toBe(false)
    // The site hears nothing about settings.
    expect(JSON.stringify(m.friends.linkServers())).not.toMatch(/config\.yml|plugins/)
  })

  it('wait for the restart, all of them, and may be taken back', async () => {
    const m = await setup({ ...WITH_BASE, Old: { jar: pluginJar('Old') } })
    await m.install('Old')
    await m.start()
    await m.act('disable', 'Old.jar')
    expect([m.state().addons?.restart, await m.files(), await m.list()]).toEqual([true, ['Old.jar'], { 'Old.jar.disabled': 'modrinth off' }])
    // Back as it was: there is nothing to restart for.
    await m.act('enable', 'Old.jar.disabled')
    expect(m.state().addons).toEqual({ count: 1, restart: false, busy: false })
    await m.install('Top')
    await m.act('remove', 'Old.jar')
    await m.friends.addAddon('srv0', await m.jar('own.jar', pluginJar('Own')))
    await m.act('remove', 'own.jar')
    expect([m.state().addons, await m.files()]).toEqual([{ count: 2, restart: true, busy: false }, ['Old.jar']])
    await m.friends.restartServer('srv0')
    await m.until(() => m.state().status === 'running')
    expect([m.state().addons, await m.files()]).toEqual([{ count: 2, restart: false, busy: false }, ['Base.jar', 'Top.jar']])
  })

  it('are finished by the next launch when this one is killed', async () => {
    const m = await setup({ ...WITH_BASE, Old: { jar: pluginJar('Old') } })
    await m.install('Old')
    await m.start()
    await m.install('Top')
    await m.act('remove', 'Old.jar')
    const list = await readFile(join(m.dir, 'mc-world-addons.json'))
    const { changes } = JSON.parse(list.toString()) as { changes: { from: string; to: string }[] }
    // Killed after the first file was moved.
    const first = changes.find((c) => c.to === 'Base.jar')!
    await copyFile(join(m.dir, '.mc-world-addons', first.from), m.at('Base.jar'))
    await rm(join(m.dir, '.mc-world-addons', first.from))
    const next = m.launch()
    await next.friends.startServer('srv0')
    await m.until(() => next.server.state().status === 'running')
    expect(await m.files()).toEqual(['Base.jar', 'Top.jar'])
    expect((await next.friends.addons('srv0')).map((a) => a.source)).toEqual(['modrinth', 'modrinth'])
  })

  // A folder without the right to write answers as a file that Windows holds.
  it.skipIf(process.platform === 'win32')('a file that is still held does not let a half of the change start', async () => {
    const m = await setup(WITH_BASE)
    await m.put('mine.jar', pluginJar('Mine'))
    await m.start()
    await m.install('Top')
    await chmod(m.at(), 0o500)
    try {
      await m.friends.stopServer('srv0')
      await expect(m.friends.startServer('srv0')).rejects.toMatchObject({ code: 'SERVER_BUSY' })
      expect([m.state().error?.code, m.server.state().status, await m.files()]).toEqual(['SERVER_BUSY', 'stopped', ['mine.jar']])
    } finally {
      await chmod(m.at(), 0o700)
    }
    await m.start()
    expect(await m.files()).toEqual(['Base.jar', 'Top.jar', 'mine.jar'])
  })
})

describe('a server that did not start', () => {
  const crash = async (log: string) => {
    const m = await setup({}, { type: 'fabric' })
    await m.friends.addAddon('srv0', await m.jar('bad.jar', modJar('badmod')))
    await writeFile(join(m.dir, 'fake-mode'), 'crash')
    await writeFile(join(m.dir, 'fake-log'), log)
    await m.start()
    return m
  }

  it('names the mod and forgets the failure when it is turned off', async () => {
    const m = await crash("java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'badmod' at 'bad.Bad'!")
    await m.until(() => m.state().error?.code === 'ADDON_FAILED')
    expect(m.state()).toMatchObject({ error: { params: { name: 'Мод badmod' } }, addons: { culprit: { file: 'bad.jar' } } })
    await m.act('disable', 'bad.jar')
    expect(m.state()).toMatchObject({ status: 'stopped', addons: { count: 1 } })
    expect([m.state().error, m.state().addons?.culprit]).toEqual([undefined, undefined])
  })

  it('does not name a mod the log does not blame, or one that is not here', async () => {
    for (const log of ['java.net.BindException: Address already in use', "Could not execute entrypoint stage 'main' due to errors, provided by 'someone' at 'a.B'!"]) {
      const m = await crash(log)
      await new Promise((r) => setTimeout(r, 100))
      expect([m.state().error?.code, m.state().addons?.culprit]).toEqual(['SERVER_FAILED', undefined])
    }
  })
})

describe('the pinned plugins for mobs', () => {
  const model = MOB_PLUGINS[0], RIVAL = { jar: pluginJar('BetterModel', 'description: another\n'), file: 'bettermodel-9.jar' }
  it('cannot be changed or replaced: not from the catalog, not as a dependency, not from a file', async () => {
    const m = await setup({ [model.project]: RIVAL, Fork: { jar: pluginJar('Fork', 'provides: [BetterMob]\n') }, Exact: { jar: pluginJar('Exact'), needs: [{ version: `${model.project}v9` }] }, Friend: { jar: pluginJar('Friend'), needs: [{ id: model.project }] } }, { features: ['mobs'] })
    await m.put(PACK, packBytes())
    await m.put('old-model.jar.disabled', RIVAL.jar)
    expect(await m.list()).toEqual({ [PACK]: 'launcher', 'old-model.jar.disabled': 'own off' })
    for (const action of ['disable', 'remove'] as const) await expect(m.act(action, PACK)).rejects.toMatchObject({ code: 'ADDON_LOCKED', params: { name: 'MCW Mob Pack' } })
    await expect(m.act('enable', 'old-model.jar.disabled')).rejects.toMatchObject({ code: 'ADDON_LOCKED' })
    for (const project of [model.project, 'Fork']) await expect(m.install(project)).rejects.toMatchObject({ code: 'ADDON_LOCKED' })
    await expect(m.friends.addAddon('srv0', await m.jar('innocent.jar', RIVAL.jar))).rejects.toMatchObject({ code: 'ADDON_LOCKED', params: { name: 'BetterModel' } })
    // Another version is required: this does not fit. Any version is required: the pinned one does.
    await expect(m.install('Exact')).rejects.toBeTruthy()
    await m.install('Friend')
    expect(await m.files()).toEqual(['Friend.jar', PACK, 'old-model.jar.disabled'].sort())
  })

  const other = { Mine: { jar: pluginJar('Mine') }, Late: { jar: pluginJar('Late') } }
  const enable = async (m: Awaited<ReturnType<typeof setup>>) => {
    m.friends.enableMobs('srv0', 'running', true)
    // The list of plugins is a part of the way back.
    await expect(m.install('Late')).rejects.toMatchObject({ code: 'SERVER_BUSY' })
    await m.until(() => m.friends.mobSupport('srv0').state !== 'working')
  }

  it('come beside the plugins of the owner, with the changes that waited', async () => {
    const m = await setup(other)
    await m.install('Mine')
    await m.put('hand.jar', pluginJar('Hand'))
    await m.start()
    await m.install('Late')
    await m.act('disable', 'Mine.jar')
    await enable(m)
    expect(m.friends.mobSupport('srv0')).toEqual({ state: 'on' })
    expect(await m.list()).toEqual({ 'Late.jar': 'modrinth', 'Mine.jar.disabled': 'modrinth off', 'hand.jar': 'own', [PACK]: 'launcher' })
  })

  it('and go away after a failure without them', async () => {
    const m = await setup(other)
    await m.install('Mine')
    await m.put('hand.jar', pluginJar('Hand'))
    await m.start()
    await m.install('Late')
    await m.act('disable', 'Mine.jar')
    m.mute()
    await enable(m)
    expect(m.friends.mobSupport('srv0')).toMatchObject({ state: 'off', failed: 'START_FAILED' })
    expect(await m.list()).toEqual({ 'Late.jar': 'modrinth', 'Mine.jar.disabled': 'modrinth off', 'hand.jar': 'own' })
  })
})

it('searches only for what works on this server', async () => {
  const facets: string[][][] = []
  const source = new Modrinth(async (input) => {
    facets.push(JSON.parse(new URL(String(input)).searchParams.get('facets')!) as string[][])
    const hit = (id: string, client: string, server: string) => ({ project_id: id, title: id, description: '', downloads: 1, icon_url: null, client_side: client, server_side: server })
    return Response.json({ hits: [hit('Both', 'required', 'required'), hit('Game', 'required', 'unsupported'), hit('Server', 'optional', 'required')], total_hits: 3 })
  })
  const search = (kind: SourceKind) => source.search({ kind, version: '26.3', query: '', offset: 0 }).then(({ items }) => items.map((i) => `${i.id}${i.friends ? ' friends' : ''}`))
  expect(await search('server-mod')).toEqual(['Both friends', 'Server'])
  // The sides of a project with a plugin tell about its mod for the game.
  expect(await search('plugin')).toEqual(['Both', 'Game', 'Server'])
  expect(facets).toEqual([
    [['project_type:mod'], ['categories:fabric'], ['versions:26.3'], ['server_side:required', 'server_side:optional']],
    [['project_type:plugin'], ['categories:paper', 'categories:spigot', 'categories:bukkit'], ['versions:26.3']],
  ])
})
