import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpServerWakeSource } from '@adapters/servers/serverWake'
import { MemoryStore } from '@adapters/store/memoryStore'
import { GameControllerImpl } from '@core/GameController'
import { ServerServiceImpl } from '@core/services/ServerService'
import { SERVERS_URL } from '@shared/servers'
import type { LauncherServer, ServerStatus } from '@shared/servers'
import { FakeDiagnostics, FakeInstallation, FakeJava, FakeLaunch, FakeSession, FakeSettings } from '../helpers/fakeServices'
import { spyLogger } from '../helpers/testDeps'

const server: LauncherServer = {
  id: 'survival', name: 'Survival', address: 'survival.example.com', port: 25570,
  version: null, status: 'offline', players: null,
}

function response(status: ServerStatus, code = 200) {
  return Response.json({ id: server.id, status, players: null }, { status: code })
}

async function setup(listStatus: ServerStatus = 'offline') {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const logger = spyLogger()
  const clock = { now: Date.now }
  const servers = new ServerServiceImpl({
    source: { fetch: async () => ({ servers: [{ ...server, status: listStatus }] }) },
    wakeSource: new HttpServerWakeSource(SERVERS_URL, fetch),
    cache: { read: async () => undefined, write: async () => undefined },
    file: { sync: async () => ({ managed: [], changed: false }) },
    store: new MemoryStore(),
    clock,
    logger,
  })
  await servers.refresh()
  const installation = new FakeInstallation()
  installation.state = 'installed'
  const java = new FakeJava()
  java.installed = true
  const launch = new FakeLaunch()
  const game = new GameControllerImpl({
    settings: new FakeSettings(), installation, java, launch, session: new FakeSession(),
    diagnostics: new FakeDiagnostics(), logger, clock,
    servers: {
      find: (id) => servers.find(id),
      prepareJoin: (item, signal) => servers.prepareJoin(item, signal),
      syncGameDir: async () => undefined,
    },
  })
  await game.refresh()
  await game.settled()
  return { fetch, servers, launch, game }
}

describe('wake before joining a server', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('immediately launches a server listed as online', async () => {
    const { fetch, game, launch } = await setup('online')
    await game.playOnServer(server.id)
    await game.settled()
    expect(fetch).not.toHaveBeenCalled()
    expect(launch.requests.at(0)?.server).toEqual({ host: server.address, port: server.port })
  })

  it('rechecks an online entry from an old list before joining', async () => {
    const { fetch, game, launch } = await setup('online')
    await vi.advanceTimersByTimeAsync(31_000)
    fetch.mockResolvedValueOnce(response('offline'))
      .mockResolvedValueOnce(response('starting', 202))
      .mockResolvedValueOnce(response('online'))
    const play = game.playOnServer(server.id)
    await vi.advanceTimersByTimeAsync(3000)
    await play
    await game.settled()
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST', 'GET'])
    expect(launch.startCalls).toBe(1)
  })

  it('wakes an offline server, polls starting until online and launches exactly once', async () => {
    const { fetch, game, launch, servers } = await setup()
    fetch.mockResolvedValueOnce(response('offline', 202))
      .mockResolvedValueOnce(response('starting'))
      .mockResolvedValueOnce(response('online'))
    const play = game.playOnServer(server.id)
    expect(servers.state().join).toMatchObject({ kind: 'waking', id: server.id })
    await expect(game.primary()).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await expect(game.playOnServer(server.id)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await vi.advanceTimersByTimeAsync(3000)
    expect(launch.startCalls).toBe(0)
    expect(servers.find(server.id)?.status).toBe('starting')
    await vi.advanceTimersByTimeAsync(3000)
    await play
    await game.settled()
    expect(servers.state().join).toBeUndefined()
    expect(fetch.mock.calls.map(([url, opts]) => [String(url).split('/').at(-1), opts?.method, new Headers(opts?.headers).get('cache-control')]))
      .toEqual([['wake', 'POST', 'no-store'], ['status', 'GET', 'no-store'], ['status', 'GET', 'no-store']])
    expect(launch.startCalls).toBe(1)
    expect(launch.requests.at(0)?.server).toEqual({ host: server.address, port: server.port })
  })

  it('sends wake again when a stopping server goes offline', async () => {
    const { fetch, game, launch } = await setup('stopping')
    fetch.mockResolvedValueOnce(response('stopping', 202))
      .mockResolvedValueOnce(response('stopping'))
      .mockResolvedValueOnce(response('offline'))
      .mockResolvedValueOnce(response('starting', 202))
      .mockResolvedValueOnce(response('online'))
    const play = game.playOnServer(server.id)
    await vi.advanceTimersByTimeAsync(9000)
    await play
    await game.settled()
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET', 'POST', 'GET'])
    expect(launch.startCalls).toBe(1)
  })

  it('shows a timeout at three minutes and never launches', async () => {
    const { fetch, game, launch, servers } = await setup()
    fetch.mockResolvedValueOnce(response('starting', 202))
      .mockImplementation(async () => response('starting'))
    const play = game.playOnServer(server.id)
    await vi.advanceTimersByTimeAsync(179_999)
    expect(servers.state().join?.kind).toBe('waking')
    await vi.advanceTimersByTimeAsync(1)
    await play
    expect(servers.state().join).toEqual({ kind: 'timeout', id: server.id })
    expect(launch.startCalls).toBe(0)
  })

  it('aborts the active request on Cancel and allows another Play immediately after cancellation', async () => {
    const { fetch, game, launch, servers } = await setup()
    fetch.mockImplementationOnce(async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    }))
    const play = game.playOnServer(server.id)
    game.cancelWake()
    await play
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(servers.state().join).toBeUndefined()
    expect(launch.startCalls).toBe(0)
    await game.primary()
    await game.settled()
    expect(launch.startCalls).toBe(1)
  })

  it('polls through a 429 and honors Retry-After before sending another wake', async () => {
    const { fetch, game, launch } = await setup()
    fetch.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '8' } }))
      .mockResolvedValueOnce(response('offline'))
      .mockResolvedValueOnce(response('offline'))
      .mockResolvedValueOnce(response('offline'))
      .mockResolvedValueOnce(response('starting', 202))
      .mockResolvedValueOnce(response('online'))
    const play = game.playOnServer(server.id)
    await vi.advanceTimersByTimeAsync(6000)
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET'])
    await vi.advanceTimersByTimeAsync(6000)
    await play
    await game.settled()
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET', 'GET', 'POST', 'GET'])
    expect(launch.startCalls).toBe(1)
  })

  it.each(['site down', '404'] as const)('falls back to quick join when the endpoint fails (%s)', async (failure) => {
    const { fetch, game, launch, servers } = await setup()
    if (failure === '404') fetch.mockResolvedValueOnce(new Response(null, { status: 404 }))
    else fetch.mockRejectedValueOnce(new TypeError('fetch failed'))
    await game.playOnServer(server.id)
    await game.settled()
    expect(servers.state().join).toEqual({ kind: 'fallback', id: server.id })
    expect(launch.startCalls).toBe(1)
  })
})
