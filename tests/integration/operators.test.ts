import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { freePort, spawnServer } from '../../src/adapters/hosting/serverProcess'
import { offlineUuid } from '../../src/core/offlineUuid'
import { ServerAddons } from '../../src/adapters/hosting/serverAddons'
import { Modrinth } from '../../src/adapters/minecraft/modrinth'
import { FriendsService } from '../../src/core/services/FriendsService'
import type { FriendsDeps } from '../../src/core/services/FriendsService'
import { HostedServerController } from '../../src/core/services/HostedServer'
import { DEFAULT_HOSTED_CONFIG } from '../../src/shared/friends'
import type { NetEvent } from '../../src/shared/netWorker'

const fixture = resolve('tests/fixtures/fake-server.mjs')
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
const entry = (name: string) => ({ uuid: offlineUuid(name), name, level: 4, bypassesPlayerLimit: false })
const ends: (() => Promise<void>)[] = []
afterEach(async () => { for (const end of ends.splice(0)) await end() })

/** A server made by an older launcher, unless the test makes its own. */
async function setup(ops?: string, over: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mcwl-ops-')), dir = join(root, 'srv')
  await mkdir(dir)
  if (ops !== undefined) await writeFile(join(dir, 'ops.json'), ops)
  const data = new Map<string, unknown>([['friends.servers', [{ id: 'srv', name: 'Мир', config: DEFAULT_HOSTED_CONFIG, code: 'ABCDEFGH', hostToken: 't', ...over }]]])
  const who = { nickname: 'Steve' as string | null }
  const sent: { t: string; [k: string]: unknown }[] = []
  let net: (e: NetEvent) => void = () => undefined
  let type: (text: string) => void = () => undefined
  const server = new HostedServerController({
    ensureJava: async () => ({ path: process.execPath, version: '25', major: 25, arch: 'arm64', source: 'managed' }),
    ensureJar: async () => 'server.jar',
    spawn: (_java, args, cwd) => {
      const p = spawnServer(process.execPath, [fixture, ...args.filter((a) => !a.startsWith('-X'))], cwd)
      type = (text) => p.write(`${text}\n`)
      return p
    },
    freePort, memoryMb: () => 1024, logger, stopTimeoutMs: 1500, commandTimeoutMs: 1000,
  })
  const friends = new FriendsService({
    store: { get: (k: string) => structuredClone(data.get(k)), set: (k: string, v: unknown) => void data.set(k, structuredClone(v)) }, server, serversDir: root, logger, copy: {}, addons: new ServerAddons(new Modrinth(async () => { throw new Error('offline') })),
    net: { send: async (m: { t: string }) => void sent.push(m), onEvent: (cb: typeof net) => { net = cb; return () => undefined } },
    coordinator: { info: async () => ({}), createRoom: async () => ({ code: 'BCDEFGHJ', hostToken: 'n' }) },
    nickname: () => who.nickname, account: () => null, withAccountToken: () => null, onGameStopped: () => () => undefined, record: () => undefined,
  } as unknown as FriendsDeps)
  ends.push(() => friends.shutdown())
  const names = async (id = 'srv') => (JSON.parse(await readFile(join(root, id, 'ops.json'), 'utf8')) as { name: string }[]).map((e) => e.name)
  const until = async (done: () => boolean | Promise<boolean>) => { for (let i = 0; i < 200 && !(await done()); i++) await new Promise((r) => setTimeout(r, 15)); expect(await done()).toBe(true) }
  const shown = (id = 'srv') => friends.state().servers.find((s) => s.id === id)!.operators
  return {
    friends, dir, data, sent, names, until, shown,
    start: async (id = 'srv') => { await friends.startServer(id); await until(() => sent.some((m) => m.t === 'host-start') && shown(id).length > 0) },
    stop: async () => { await friends.stopServer(); sent.length = 0 },
    rename: (nickname: string | null) => { who.nickname = nickname; friends.accountChanged() },
    join: async (name: string) => { type(`join ${name}`); await until(() => server.state().players.includes(name)) },
    operators: async () => JSON.parse(await readFile(join(dir, 'ops.json'), 'utf8')) as unknown,
    peer: (nickname: string, verified: boolean) => net({ t: 'host-state', online: true, peers: [{ peer: 'p', nickname, verified, state: 'connected' }] }),
    type: (text: string) => type(text),
    commands: () => readFile(join(dir, 'fake-commands.txt'), 'utf8').catch(() => ''),
  }
}

describe('the host is an operator', () => {
  it('of a server made before this version', async () => {
    const m = await setup('[]')
    await m.start()
    expect(JSON.parse(await readFile(join(m.dir, 'ops.json'), 'utf8'))).toEqual([entry('Steve')])
    expect(m.shown()).toEqual(['Steve'])
    expect(m.sent.find((s) => s.t === 'host-start')).toMatchObject({ hostNickname: 'Steve', serverDir: m.dir })
  })

  it('of a new server', async () => {
    const m = await setup()
    const id = (await m.friends.createServer('Новый', DEFAULT_HOSTED_CONFIG)).servers.at(-1)!.id
    await m.start(id)
    expect(await m.names(id)).toEqual(['Steve'])
  })

  it('under the new nickname only, and operators added by hand stay as they were', async () => {
    const byHand = { ...entry('Anna'), level: 2 }
    const m = await setup(JSON.stringify([byHand]))
    await m.start()
    await m.stop()
    m.rename('Steve_2')
    await m.start()
    expect(JSON.parse(await readFile(join(m.dir, 'ops.json'), 'utf8'))).toEqual([byHand, entry('Steve_2')])
  })

  it('at once when the nickname changes while the server works', async () => {
    const m = await setup()
    await m.start()
    // The old one has not even joined, and the new one gets the rights only then: the server would take it for somebody's account.
    m.rename('Steve_2')
    await m.until(async () => (await m.names()).length === 0)
    await m.join('Steve_2')
    await m.until(() => m.shown().join() === 'Steve_2')
    expect(await m.operators()).toEqual([entry('Steve_2')])
    expect(m.sent).toContainEqual({ t: 'host-nickname', nickname: 'Steve_2' })
  })

  it('keeps the old nickname when it was the player who had made it an operator', async () => {
    const m = await setup(JSON.stringify([entry('Steve')]))
    await m.start()
    await m.stop()
    m.rename('Steve_2')
    await m.start()
    expect(await m.names()).toEqual(['Steve', 'Steve_2'])
  })

  it('and a list that cannot be read is left alone', async () => {
    const m = await setup('[{"uuid":')
    await m.friends.startServer('srv')
    await m.until(() => m.sent.some((s) => s.t === 'host-start'))
    expect(await readFile(join(m.dir, 'ops.json'), 'utf8')).toBe('[{"uuid":')
  })
})

describe('the crown next to a player', () => {
  it('gives and takes the rights in the working server', async () => {
    const m = await setup()
    await m.start()
    m.peer('Alex', true)
    // Connected, but not in the game yet.
    await expect(m.friends.setOperator('srv', 'Alex', true)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await m.join('Alex')
    expect((await m.friends.setOperator('srv', 'Alex', true)).servers[0]!.operators).toEqual(['Steve', 'Alex'])
    expect(await m.operators()).toEqual([entry('Steve'), entry('Alex')])
    expect((await m.friends.setOperator('srv', 'Alex', false)).servers[0]!.operators).toEqual(['Steve'])
    expect(await m.names()).toEqual(['Steve'])
  })

  it('gives nothing to a nickname that MC World has not confirmed, but takes it back', async () => {
    const m = await setup()
    await m.start()
    m.peer('Alex', false)
    await m.join('Alex')
    await expect(m.friends.setOperator('srv', 'Alex', true)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(m.friends.setOperator('srv', 'Nobody', true)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(await m.names()).toEqual(['Steve'])
    // Made in the game: the launcher shows it without being asked.
    m.type('op Alex')
    await m.until(() => m.shown().includes('Alex'))
    await m.friends.setOperator('srv', 'Alex', false)
    expect(await m.names()).toEqual(['Steve'])
  })

  it('takes the rights of an operator added by hand who has never joined', async () => {
    const m = await setup(JSON.stringify([entry('Anna')]))
    await m.start()
    m.peer('Anna', false)
    await m.friends.setOperator('srv', 'Anna', false)
    expect(await m.operators()).toEqual([entry('Steve')])
  })

  it.each(['Alex\nstop', 'Alex\rop Eve', '@a', 'Alex Eve', '', 'ТриБогатыря', 'a'.repeat(17)])('lets no %j into the console', async (nickname) => {
    const m = await setup()
    await m.start()
    m.peer(nickname, true)
    const before = await m.commands()
    await expect(m.friends.setOperator('srv', nickname, true)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(m.friends.setOperator('srv', nickname, false)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(await m.commands()).toBe(before)
  })

  it('never takes the rights of the host and needs a working server', async () => {
    const m = await setup()
    await expect(m.friends.setOperator('srv', 'Alex', true)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await m.start()
    await expect(m.friends.setOperator('srv', 'steve', false)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('says so when the server did not do it', async () => {
    const m = await setup()
    await m.start()
    m.peer('Alex', true)
    await m.join('Alex')
    m.type('hush')
    await expect(m.friends.setOperator('srv', 'Alex', true)).rejects.toMatchObject({ code: 'UNKNOWN' })
  })
})
