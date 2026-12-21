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

function service(remove: () => Promise<void>, opts: { stopFails?: boolean } = {}) {
  const store = confLikeStore({
    'friends.enabled': true,
    'friends.hosted': { id: 'srv', name: 'Сервер Steve', config: DEFAULT_HOSTED_CONFIG, code: 'P9MXR4TA', hostToken: 'token' },
    'friends.list': [{ code: 'ABCDEFGH', name: 'Сервер Alex', hostNickname: 'Alex', version: '26.3', type: 'vanilla' }],
  })
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
  const deps = {
    store,
    server: {
      onChange: () => () => undefined,
      state: () => ({ status: 'stopped', progress: null, port: null, error: null }),
      stop: opts.stopFails ? () => Promise.reject(new Error('java hung')) : () => Promise.resolve(),
      log: () => [],
    },
    net: { send: () => Promise.resolve(), onEvent: () => () => undefined },
    coordinator: { remove },
    serversDir: '/tmp/servers',
    nickname: () => 'Steve',
    withAccountToken: () => null,
    play: () => Promise.resolve(),
    onGameStopped: () => () => undefined,
    logger,
    record: () => undefined,
  } as unknown as FriendsDeps
  return { svc: new FriendsService(deps), store, logger }
}

describe('FriendsService removal', () => {
  it.each([
    ['the room is already gone (404)', () => Promise.reject(new CoordinatorFailure(404, 'not_found'))],
    ['the coordinator is unreachable', () => Promise.reject(new CoordinatorFailure(0, 'network'))],
    ['the room was deleted', () => Promise.resolve()],
  ])('removes the hosted server from the launcher when %s', async (_name, remove) => {
    const { svc, store } = service(remove)
    const state = await svc.deleteServer()
    expect(state.hosted).toBeNull()
    expect(store.data.get('friends.hosted')).toBeNull()
  })

  it('a server that fails to stop is still removed', async () => {
    const { svc, logger } = service(() => Promise.resolve(), { stopFails: true })
    expect((await svc.deleteServer()).hosted).toBeNull()
    expect(logger.warn).toHaveBeenCalled()
  })

  it('a 404 is logged as already gone, not as a failure', async () => {
    const { svc, logger } = service(() => Promise.reject(new CoordinatorFailure(404, 'not_found')))
    await svc.deleteServer()
    expect(logger.warn).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith('the room was already gone', expect.anything())
  })

  it('removes a friend server from the list', () => {
    const { svc } = service(() => Promise.resolve())
    expect(svc.removeFriend('ABCDEFGH').friends).toEqual([])
  })
})
