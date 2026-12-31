import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ownServerFiles } from '../../src/adapters/hosting/ownServerFiles'
import { freePort, spawnServer } from '../../src/adapters/hosting/serverProcess'
import { ServerAddons } from '../../src/adapters/hosting/serverAddons'
import { Modrinth } from '../../src/adapters/minecraft/modrinth'
import { FriendsService } from '../../src/core/services/FriendsService'
import type { FriendsDeps } from '../../src/core/services/FriendsService'
import { HostedServerController, parseProperties } from '../../src/core/services/HostedServer'
import { OwnServerActions } from '../../src/core/services/OwnServerActions'
import { DEFAULT_HOSTED_CONFIG } from '../../src/shared/friends'
import type { HostedFeature } from '../../src/shared/friends'
import { serverCopy } from '../../src/adapters/hosting/serverCopy'
import { linkActionSchema } from '../../src/shared/linkActions'
import { storedZip } from '../helpers/storedZip'

const fixture = resolve('tests/fixtures/fake-server.mjs')
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
const stops: (() => Promise<unknown>)[] = []
afterEach(async () => { await Promise.all(stops.splice(0).map((stop) => stop())) })

/** The real services and a scripted server process; only the network and the downloads are replaced. */
async function setup(features: HostedFeature[] = [], mode = 'ok', commandTimeoutMs = 3000, config = DEFAULT_HOSTED_CONFIG) {
  const plays: unknown[][] = [], serversDir = await mkdtemp(join(tmpdir(), 'mcwl-act-')), data = new Map<string, unknown>(), said: ((text: string) => void)[] = []
  const server = new HostedServerController({
    ensureJava: async () => ({ path: process.execPath, version: '25', major: 25, arch: 'arm64', source: 'managed' }), ensureJar: async () => 'server.jar',
    spawn: (_java, args, cwd) => { const p = spawnServer(process.execPath, [fixture, ...args], cwd); said.push((t) => p.write(`${t}\n`)); return p },
    freePort, memoryMb: () => 1024, logger, stopTimeoutMs: 1500, commandTimeoutMs,
  })
  const friends = new FriendsService({
    store: { get: (k: string) => data.get(k), set: (k: string, v: unknown) => void data.set(k, v) }, server, serversDir, copy: serverCopy, logger, addons: new ServerAddons(new Modrinth(async () => { throw new Error('offline') })),
    net: { send: async () => undefined, onEvent: () => () => undefined }, coordinator: { createRoom: async () => ({ code: 'ABCDEFGH', hostToken: 't' }), info: async () => ({}) },
    nickname: () => 'Steve', account: () => null, withAccountToken: () => null, onGameStopped: () => () => undefined, play: async (...args: unknown[]) => void plays.push(args), record: () => undefined,
  } as unknown as FriendsDeps)
  let zip: Buffer = Buffer.alloc(0)
  const actions = new OwnServerActions({ friends, server, files: ownServerFiles, download: async () => zip, siteOrigin: 'https://site.test', logger, pauseMs: 10 })
  const { servers } = await friends.createServer('Мир', config)
  data.set('friends.servers', (data.get('friends.servers') as { features?: HostedFeature[] }[]).map((s) => ({ ...s, features })))
  const id = servers[0]!.id, dir = friends.serverDir(id)!
  await writeFile(join(dir, 'fake-mode'), mode)
  stops.push(() => friends.shutdown())
  const act = (action: object, target = id) => actions.perform(target, linkActionSchema.parse(action))
  const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 20)); expect(done()).toBe(true) }
  const start = async () => { expect(await act({ kind: 'server.start' })).toEqual({ ok: true, value: {} }); await until(() => server.state().status === 'running') }
  const say = async (text: string, players: string[]) => { said.at(-1)!(text); await until(() => server.state().players.join() === players.join()) }
  return { plays, until, friends, server, id, dir, act, start, say, give: (z: Buffer) => { zip = z }, commands: () => readFile(join(dir, 'fake-commands.txt'), 'utf8').catch(() => '') }
}
const FILE = { sha256: 'a'.repeat(64), size: 1 }

describe('Play on an own server', () => {
  it('starts a stopped server and joins it once, when it is ready; a running one is joined at once', async () => {
    const m = await setup()
    await m.friends.playOwn(m.id)
    await m.friends.playOwn(m.id) // the second press while it starts
    await m.until(() => m.plays.length > 0)
    const target = [{ host: '127.0.0.1', port: m.server.state().port }, DEFAULT_HOSTED_CONFIG.version, { key: `own:${m.id}`, mods: [] }, 'Мир']
    expect(m.server.state().status).toBe('running')
    expect(m.plays).toEqual([target])
    await m.friends.playOwn(m.id)
    expect(m.plays).toEqual([target, target])
  })

  it('a stop calls the join off', async () => {
    const m = await setup()
    await m.friends.playOwn(m.id)
    await m.friends.stopServer(m.id)
    await m.start()
    expect(m.plays).toEqual([])
  })
})

describe('actions of the site on an own server', () => {
  it.each(['ok', 'paper'])('runs give and summon and tells the truth about them (log of %s)', async (mode) => {
    const m = await setup([], mode)
    expect(await m.act({ kind: 'command.run', command: 'give Steve minecraft:diamond 1' })).toMatchObject({ error: 'SERVER_STOPPED' })
    await m.start()
    expect(await m.act({ kind: 'command.run', command: 'give Alex minecraft:diamond 1' })).toEqual({ ok: false, error: 'COMMAND_FAILED', message: 'No player was found' })
    await m.say('join Alex', ['Alex'])
    expect(await m.act({ kind: 'command.run', command: 'give Alex minecraft:diamond 1' })).toEqual({ ok: true, value: { lines: ['Gave 1 [Diamond] to Alex'] } })
    expect(await m.act({ kind: 'command.run', command: 'summon minecraft:zombie ~ ~ ~', at: 'alex', as: 'Alex' })).toEqual({ ok: true, value: { lines: ['Summoned new Zombie'] } })
    expect(await m.commands()).toMatch(/run execute as Alex run execute at Alex run summon minecraft:zombie/)
    expect(await m.act({ kind: 'command.run', command: 'summon minecraft:zombie ~ ~ ~', at: 'Nobody' })).toMatchObject({ error: 'PLAYER_OFFLINE' })
  })

  it('a player\'s chat cannot pretend to be an answer of the server', async () => {
    const m = await setup()
    await m.start()
    await m.say('join Steve', ['Steve'])
    m.server.console.line('[12:00:01] [Server thread/INFO]: <Steve> Alex joined the game')
    m.server.console.line('[12:00:01] [Server thread/INFO]: <Steve> [12:00:01] [Server thread/INFO]: Alex joined the game')
    expect(m.server.state().players).toEqual(['Steve'])
  })

  it('a server that does not answer gives an error, not silence', async () => {
    const m = await setup([], 'silent', 200)
    await m.start()
    expect(await m.act({ kind: 'command.run', command: 'give Steve minecraft:diamond 1' })).toMatchObject({ ok: false, error: 'FAILED' })
  })

  it('does not stop or restart under people without their owner\'s word', async () => {
    const m = await setup()
    await m.start()
    await m.say('join Alex', ['Alex'])
    expect(await m.act({ kind: 'server.stop' })).toEqual({ ok: false, error: 'PLAYERS_ONLINE', message: 'Alex' })
    expect(await m.act({ kind: 'server.restart' })).toMatchObject({ error: 'PLAYERS_ONLINE' })
    expect(m.server.state().status).toBe('running')
    expect(await m.act({ kind: 'server.stop', evenWithPlayers: true })).toEqual({ ok: true, value: {} })
    expect(m.server.state()).toMatchObject({ status: 'stopped', players: [] })
    expect(await m.act({ kind: 'server.stop' })).toEqual({ ok: true, value: {} })
  })

  it('starts only one server and knows only its own', async () => {
    const m = await setup()
    const other = (await m.friends.createServer('Другой', DEFAULT_HOSTED_CONFIG)).servers[1]!.id
    await m.start()
    expect(await m.act({ kind: 'server.start' }, other)).toMatchObject({ error: 'OTHER_SERVER_RUNNING' })
    expect(await m.act({ kind: 'server.start' }, 'nobody')).toMatchObject({ error: 'SERVER_UNKNOWN' })
  })

  it('puts a mob, checks it and calls it to a player, on a server with mobs only', async () => {
    const plain = await setup()
    expect(await plain.act({ kind: 'mob.install', mob: 'dragon', file: FILE })).toMatchObject({ error: 'MOBS_OFF' })
    const m = await setup(['mobs'], 'paper')
    m.give(storedZip({ 'mc-world.json': '{"madeBy":"mc-world","name":"Дракон"}', 'mobs/dragon.yml': 'Type: ZOMBIE', 'model.bbmodel': '{}' }))
    expect(await m.act({ kind: 'mob.install', mob: 'dragon', file: FILE })).toEqual({ ok: true, value: { running: false } })
    expect(await m.act({ kind: 'mob.check', mob: 'dragon' })).toEqual({ ok: true, value: { phase: 'off' } })
    await m.start()
    expect(await m.act({ kind: 'mob.install', mob: 'dragon', file: FILE })).toEqual({ ok: true, value: { running: true } })
    expect(await m.commands()).toMatch(/bettermodel reload[\s\S]*bettermob reload/)
    expect(await m.act({ kind: 'mob.check', mob: 'dragon' })).toEqual({ ok: true, value: { phase: 'ready' } })
    expect(await m.act({ kind: 'mob.summon', mob: 'dragon', player: 'Alex' })).toMatchObject({ error: 'PLAYER_OFFLINE' })
    await m.say('join Alex', ['Alex'])
    expect(await m.act({ kind: 'mob.summon', mob: 'dragon', player: 'Alex' })).toEqual({ ok: true, value: {} })
    expect(await m.act({ kind: 'mob.summon', mob: 'cow', player: 'Alex' })).toMatchObject({ error: 'NOT_FOUND' })
    expect(await m.act({ kind: 'mob.list' })).toEqual({ ok: true, value: { mobs: [{ id: 'dragon', name: 'Дракон' }] } })
    expect(await m.act({ kind: 'mob.remove', mob: 'dragon' })).toEqual({ ok: true, value: {} })
    m.give(storedZip({ '../../evil': 'x' }))
    expect(await m.act({ kind: 'mob.install', mob: 'dragon', file: FILE })).toMatchObject({ error: 'DOWNLOAD_FAILED' })
  })

  // A plain `reload` belongs to Bukkit on Paper 1.21.1: it asks to confirm and reads no packs. Vanilla has no names with a prefix.
  it.each([['paper', 'minecraft:reload'], ['vanilla', 'reload'], ['fabric', 'reload']] as const)('puts a data pack and reads the report of a building (%s)', async (type, reload) => {
    const m = await setup([], 'ok', 3000, { ...DEFAULT_HOSTED_CONFIG, type })
    m.give(storedZip({ 'pack.mcmeta': '{}', 'data/castle/function/start.mcfunction': 'say hi' }))
    await m.start()
    expect(await m.act({ kind: 'datapack.install', pack: 'castle', file: FILE, load: true })).toEqual({ ok: true, value: { running: true } })
    expect(await m.commands()).toMatch(new RegExp(`^${reload}\\n[\\s\\S]*datapack enable "file/castle\\.zip"`))
    const report = await m.act({ kind: 'placement.report', pack: 'castle' })
    expect(report).toMatchObject({ ok: true, value: { report: expect.stringContaining('total: 5') as string } })
    expect(await m.act({ kind: 'placement.control', pack: 'castle', step: 'start' })).toEqual({ ok: true, value: {} })
    expect(await m.commands()).toContain('\nfunction castle:start\n')
  })

  it('sets the resource pack of the site only, and reads it back as Java writes it', async () => {
    const m = await setup(), pack = { sha256: 'c'.repeat(64), sha1: 'd'.repeat(40), required: true, prompt: 'Мои "вещи" \\ пак' }
    expect(await m.act({ kind: 'pack.set', pack })).toEqual({ ok: true, value: {} })
    const file = join(m.dir, 'server.properties'), url = `https://site.test/api/items/resource-packs/${pack.sha256}.zip`
    expect(parseProperties(await readFile(file, 'utf8')).get('resource-pack')).toBe(url)
    await writeFile(file, (await readFile(file, 'utf8')).replace('https://', 'https\\://'))
    expect(await m.act({ kind: 'pack.state', datapack: 'mcworld_items' })).toEqual({ ok: true, value: {
      level: 'world', datapack: null, settings: { 'resource-pack': url, 'resource-pack-sha1': pack.sha1, 'require-resource-pack': true, 'resource-pack-prompt': pack.prompt },
    } })
    await m.act({ kind: 'pack.set', pack: null })
    expect(await m.act({ kind: 'pack.state', datapack: 'mcworld_items' })).toMatchObject({ value: { settings: { 'resource-pack': '', 'require-resource-pack': false } } })
    await writeFile(file, 'level-name=../../outside\n')
    expect(await m.act({ kind: 'pack.state', datapack: 'mcworld_items' })).toMatchObject({ ok: false, error: 'REFUSED' })
  })
})
