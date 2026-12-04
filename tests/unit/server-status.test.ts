import { describe, expect, it, vi } from 'vitest'
import { HttpServerWakeSource } from '@adapters/servers/serverWake'
import { MemoryStore } from '@adapters/store/memoryStore'
import { ServerServiceImpl } from '@core/services/ServerService'
import { SERVERS_URL } from '@shared/servers'
import type { LauncherServer } from '@shared/servers'
import { spyLogger } from '../helpers/testDeps'

const base = { address: 'a.example.com', port: null, version: null } as const
const survival: LauncherServer = { ...base, id: 'survival', name: 'Survival', status: 'online', players: { online: 0, max: 20 } }
const creative: LauncherServer = { ...base, id: 'creative', name: 'Creative', address: 'b.example.com', status: 'offline', players: { online: 0, max: 10 } }

async function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const clock = { t: 1_000_000, now() { return this.t } }
  const servers = new ServerServiceImpl({
    source: { fetch: async () => ({ servers: [survival, creative] }) },
    wakeSource: new HttpServerWakeSource(SERVERS_URL, fetch),
    cache: { read: async () => undefined, write: async () => undefined },
    file: { sync: async () => ({ managed: [], changed: false }) },
    store: new MemoryStore(),
    clock,
    logger: spyLogger(),
  })
  await servers.refresh()
  return { fetch, servers, clock }
}

const idOf = (url: unknown) => String(url).split('/').at(-2)
const reply = (id: string, status: string, online: number, max: number) => Response.json({ id, status, players: { online, max } })

describe('live player counts (servers status endpoint)', () => {
  it('asks the no-store status endpoint for every server and updates status and players', async () => {
    const { fetch, servers } = await setup()
    fetch.mockImplementation(async (url) => idOf(url) === 'survival' ? reply('survival', 'online', 2, 20) : reply('creative', 'starting', 0, 10))
    const pushes = vi.fn()
    servers.onChange(pushes)
    await servers.refreshStatuses()
    expect(fetch.mock.calls.map(([url, init]) => [String(url), init?.method, new Headers(init?.headers).get('cache-control')]).sort()).toEqual([
      [`${SERVERS_URL}/creative/status`, 'GET', 'no-store'],
      [`${SERVERS_URL}/survival/status`, 'GET', 'no-store'],
    ])
    expect(servers.find('survival')).toMatchObject({ status: 'online', players: { online: 2, max: 20 } })
    expect(servers.find('creative')).toMatchObject({ status: 'starting', players: { online: 0, max: 10 } })
    expect(pushes).toHaveBeenCalled()
  })

  it('keeps the last value quietly when a request fails, and pushes nothing when nothing changed', async () => {
    const { fetch, servers } = await setup()
    fetch.mockImplementation(async (url) => idOf(url) === 'survival' ? reply('survival', 'online', 3, 20) : new Response(null, { status: 503 }))
    await servers.refreshStatuses()
    expect(servers.find('survival')?.players).toEqual({ online: 3, max: 20 })
    fetch.mockRejectedValue(new TypeError('fetch failed'))
    const pushes = vi.fn()
    servers.onChange(pushes)
    await expect(servers.refreshStatuses()).resolves.toBeUndefined()
    expect(servers.find('survival')?.players).toEqual({ online: 3, max: 20 })
    expect(servers.find('creative')).toEqual(creative)
    expect(servers.state().failed).toBe(false)
    expect(pushes).not.toHaveBeenCalled()
  })

  it('does not ask about a server that is being woken (the wake loop already polls it)', async () => {
    const { fetch, servers } = await setup()
    let finishWake!: (r: Response) => void
    fetch.mockImplementation(async (url, init) => {
      if (init?.method === 'POST') return new Promise<Response>((resolve) => { finishWake = resolve })
      return reply(idOf(url)!, 'offline', 0, 10)
    })
    const abort = new AbortController()
    const wake = servers.prepareJoin(creative, abort.signal)
    expect(servers.state().join).toMatchObject({ kind: 'waking', id: 'creative' })
    fetch.mockClear()
    await servers.refreshStatuses()
    expect(fetch.mock.calls.map(([url]) => idOf(url))).toEqual(['survival'])
    abort.abort()
    finishWake(new Response(null, { status: 500 }))
    await wake
  })

  it('drops an answer for a server that started waking while the request was in flight', async () => {
    const { fetch, servers } = await setup()
    let answer!: (r: Response) => void
    fetch.mockImplementation(async (url, init) => {
      if (init?.method === 'POST') return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }))
      if (idOf(url) === 'creative') return new Promise<Response>((resolve) => { answer = resolve })
      return reply('survival', 'online', 1, 20)
    })
    const round = servers.refreshStatuses()
    const abort = new AbortController()
    const wake = servers.prepareJoin(creative, abort.signal)
    answer(reply('creative', 'online', 5, 10))
    await round
    expect(servers.find('creative')?.players).toEqual({ online: 0, max: 10 })
    abort.abort()
    await wake.catch(() => undefined)
  })

  it('serves concurrent callers with one round', async () => {
    const { fetch, servers } = await setup()
    fetch.mockImplementation(async (url) => reply(idOf(url)!, 'online', 1, 20))
    await Promise.all([servers.refreshStatuses(), servers.refreshStatuses()])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps live counts when the (cached) list is fetched again, until they are older than the list cache', async () => {
    const { fetch, servers, clock } = await setup()
    fetch.mockImplementation(async (url) => reply(idOf(url)!, 'online', 4, 20))
    await servers.refreshStatuses()
    clock.t += 10_000
    await servers.refresh() // the list still says 0 players (site cache)
    expect(servers.find('survival')).toMatchObject({ status: 'online', players: { online: 4, max: 20 } })
    expect(servers.find('creative')).toMatchObject({ status: 'online', players: { online: 4, max: 20 } })
    clock.t += 61_000
    await servers.refresh()
    expect(servers.find('survival')?.players).toEqual({ online: 0, max: 20 })
    expect(servers.find('creative')?.status).toBe('offline')
  })
})
