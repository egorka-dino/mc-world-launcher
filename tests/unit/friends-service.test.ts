import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CoordinatorFailure, FriendsService } from '../../src/core/services/FriendsService'
import type { FriendsDeps } from '../../src/core/services/FriendsService'
import { DEFAULT_HOSTED_CONFIG } from '../../src/shared/friends'

/** Like the real config store (conf): `undefined` values are refused with a TypeError. */
function confLikeStore(initial: Record<string, unknown>) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    get: <T>(k: string) => data.get(k) as T | undefined,
    set: <T>(k: string, v: T) => {
      if (v === undefined) throw new TypeError('Use `delete()` to clear values')
      data.set(k, v)
    },
  }
}

function service(remove: () => Promise<void>, opts: { stopFails?: boolean; active?: boolean; stored?: Record<string, unknown> } = {}) {
  const store = confLikeStore({
    'friends.hosted': { id: 'srv', name: 'Сервер Steve', config: DEFAULT_HOSTED_CONFIG, code: 'P9MXR4TA', hostToken: 'token' },
    'friends.list': [{ code: 'ABCDEFGH', name: 'Сервер Alex', hostNickname: 'Alex', version: '26.3', type: 'vanilla' }],
    ...opts.stored,
  })
  const createRoom = vi.fn(() => Promise.resolve({ code: 'BCDEFGHJ', hostToken: 'other' }))
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
  const deps = {
    store,
    server: {
      onChange: () => () => undefined,
      state: () => ({ status: 'stopped', progress: null, port: null, error: null }),
      create: vi.fn(() => Promise.resolve()),
      updateConfig: () => Promise.resolve(),
      isActive: () => opts.active ?? false,
      start: vi.fn(() => Promise.resolve(25599)),
      stop: opts.stopFails ? () => Promise.reject(new Error('java hung')) : () => Promise.resolve(),
      log: () => [],
    },
    net: { send: () => Promise.resolve(), onEvent: () => () => undefined },
    coordinator: { remove, info: () => Promise.resolve({}), createRoom },
    serversDir: '/tmp/servers',
    nickname: () => 'Steve',
    withAccountToken: () => null,
    play: () => Promise.resolve(),
    onGameStopped: () => () => undefined,
    logger,
    record: () => undefined,
  } as unknown as FriendsDeps
  return { svc: new FriendsService(deps), store, logger, deps, createRoom }
}

describe('FriendsService removal', () => {
  it.each([
    ['the room is already gone (404)', () => Promise.reject(new CoordinatorFailure(404, 'not_found'))],
    ['the coordinator is unreachable', () => Promise.reject(new CoordinatorFailure(0, 'network'))],
    ['the room was deleted', () => Promise.resolve()],
  ])('removes the hosted server from the launcher when %s', async (_name, remove) => {
    const { svc, store } = service(remove)
    const state = await svc.deleteServer('srv')
    expect(state.servers).toEqual([])
    expect(store.data.get('friends.servers')).toEqual([])
    expect(store.data.get('friends.hosted')).toBeNull()
  })

  it('a server that fails to stop is still removed', async () => {
    const { svc, logger } = service(() => Promise.resolve(), { stopFails: true })
    await svc.startServer('srv')
    expect((await svc.deleteServer('srv')).servers).toEqual([])
    expect(logger.warn).toHaveBeenCalled()
  })

  it('a 404 is logged as already gone, not as a failure', async () => {
    const { svc, logger } = service(() => Promise.reject(new CoordinatorFailure(404, 'not_found')))
    await svc.deleteServer('srv')
    expect(logger.warn).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith('the room was already gone', expect.anything())
  })

  it('removes a friend server from the list', () => {
    const { svc } = service(() => Promise.resolve())
    expect(svc.removeFriend('ABCDEFGH').friends).toEqual([])
  })
})

const SECOND = { id: 'two', name: 'Мобы', config: { ...DEFAULT_HOSTED_CONFIG, type: 'paper' }, code: null, hostToken: null, owner: null }

describe('several own servers', () => {
  const ok = () => Promise.resolve()

  it('keeps the single server of an older launcher, with its world folder, code and settings', () => {
    const { svc, store } = service(ok)
    expect(svc.state().servers).toMatchObject([{ id: 'srv', name: 'Сервер Steve', config: DEFAULT_HOSTED_CONFIG, code: 'P9MXR4TA', status: 'stopped' }])
    expect(svc.serverDir('srv')).toBe(join('/tmp/servers', 'srv'))
    // Reading alone changes nothing on disk.
    expect(store.data.has('friends.servers')).toBe(false)
  })

  it('adds a second server and leaves the first where an older launcher finds it', async () => {
    const { svc, store } = service(ok)
    const state = await svc.createServer('Второй', DEFAULT_HOSTED_CONFIG)
    expect(state.servers.map((s) => s.name)).toEqual(['Сервер Steve', 'Второй'])
    expect(store.data.get('friends.hosted')).toMatchObject({ id: 'srv', code: 'P9MXR4TA', hostToken: 'token' })
  })

  it('a server made after going back to an older launcher appears too, and removal does not bring it back', async () => {
    const { svc, store } = service(ok, { stored: { 'friends.servers': [SECOND] } })
    expect(svc.state().servers.map((s) => s.id)).toEqual(['srv', 'two'])
    await svc.deleteServer('srv')
    expect(svc.state().servers.map((s) => s.id)).toEqual(['two'])
    expect(store.data.get('friends.hosted')).toMatchObject({ id: 'two' })
  })

  it('runs one server at a time', async () => {
    const { svc } = service(ok, { active: true, stored: { 'friends.servers': [SECOND] } })
    await expect(svc.startServer('two')).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    const free = service(ok, { stored: { 'friends.servers': [SECOND] } })
    const both = await Promise.allSettled([free.svc.startServer('two'), free.svc.startServer('srv')])
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(free.deps.server.start).toHaveBeenCalledTimes(1)
  })

  it('friends\' launchers see the server with mobs as an ordinary one', async () => {
    const { svc, createRoom } = service(ok, { stored: { 'friends.servers': [SECOND] } })
    await svc.startServer('two')
    expect(createRoom).toHaveBeenCalledWith(expect.objectContaining({ type: 'vanilla', name: 'Мобы' }))
  })

  it('the first account to sign in gets the servers; another account of this computer does not see them', async () => {
    const { svc } = service(ok, { stored: { 'friends.servers': [SECOND] } })
    expect(svc.linkServers('a'.repeat(64)).map((s) => s.id)).toEqual(['srv', 'two'])
    expect(svc.linkServers('b'.repeat(64))).toEqual([])
    await svc.createServer('Третий', DEFAULT_HOSTED_CONFIG)
    expect(svc.linkServers('b'.repeat(64)).map((s) => s.name)).toEqual(['Третий'])
    expect(JSON.stringify(svc.linkServers('a'.repeat(64)))).not.toMatch(/P9MXR4TA|token|tmp/)
  })
})
