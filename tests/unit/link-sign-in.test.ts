import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import coordinator from '../../coordinator/src/index'
import { McWorldApi } from '../../src/adapters/accounts/mcWorld'
import { HttpCoordinator } from '../../src/adapters/p2p/coordinatorClient'

const ID = 'a'.repeat(64), json = (body: unknown, status = 200) => Response.json(body, { status })
const env = { ACCOUNTS: { idFromName: (name: string) => name, get: () => ({ fetch: async () => json({ ticket: 'x'.repeat(32) }) }) }, ROOMS: {} } as unknown as Parameters<typeof coordinator.fetch>[1]
afterEach(() => { vi.unstubAllGlobals() })

describe('the sign-in is over only when the site itself says so', () => {
  const ask = (answer: () => Promise<Response>) => {
    vi.stubGlobal('fetch', vi.fn(answer))
    return new HttpCoordinator('https://link.test', (url, init) => coordinator.fetch(new Request(url as string, init), env)).linkTicket('token', 'device')
  }
  it('gives a pass to a good one', async () => expect(await ask(async () => json({ account: ID }))).toEqual({ ticket: `${ID}.${'x'.repeat(32)}` }))
  it('is over after «invalid_token»', async () => { await expect(ask(async () => json({ error: 'invalid_token' }, 401))).rejects.toMatchObject({ code: 'ACCOUNT_REAUTH_REQUIRED' }) })
  it.each([
    ['a guard in front of the site (403)', async () => new Response('<html>Attention Required!</html>', { status: 403 })], ['a guard that says 401', async () => new Response('no', { status: 401 })],
    ['another 403 of the site', async () => json({ error: 'insufficient_scope' }, 403)], ['a site that is down', async () => json({ error: 'temporarily_unavailable' }, 503)],
    ['no network', () => Promise.reject(new TypeError('failed'))], ['a strange answer', async () => json({ account: '../x' })],
  ])('is not over after %s', async (_name, answer) => expect(await ask(answer)).toEqual({ problem: 'offline' }))
  it('a refusal of the coordinator about something else does not end it either', async () => {
    expect(await new HttpCoordinator('https://link.test', async () => json({ error: 'unauthorized' }, 401)).linkTicket('t', 'd')).toEqual({ problem: 'offline' })
  })
})

describe('a file of the site', () => {
  const body = Buffer.alloc(40_000, 7), file = { sha256: createHash('sha256').update(body).digest('hex'), size: body.length }
  async function site(answer: (res: ServerResponse) => void, wait = { quietMs: 250, mostMs: 5000 }) {
    const server = createServer((_req, res) => answer(res))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      return await new McWorldApi(async () => undefined, fetch, `http://127.0.0.1:${(server.address() as AddressInfo).port}`, wait).serverFile('t', file)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  }
  /** The file in ten pieces, one every `ms`; `pieces` — how many come at all. */
  const slowly = (ms: number, pieces = 10) => (res: ServerResponse) => {
    let sent = 0
    const next = () => {
      if (sent < pieces) res.write(body.subarray(sent * 4000, ++sent * 4000))
      if (sent === 10) res.end()
      else if (sent < pieces) setTimeout(next, ms)
    }
    next()
  }
  it('comes over a slow line for as long as it goes on', async () => expect((await site(slowly(100))).equals(body)).toBe(true))
  it.each([['stops in the middle', slowly(10, 4), undefined], ['never begins', () => undefined, undefined], ['drips for ever', slowly(100), { quietMs: 250, mostMs: 500 }]])('is given up when it %s', async (_name, answer, wait) => {
    await expect(site(answer, wait)).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
  })
  it('a guard\'s 401 does not end the sign-in, the word of the site does', async () => {
    await expect(site((res) => { res.writeHead(401); res.end('no') })).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
    await expect(site((res) => { res.writeHead(401); res.end('{"error":"invalid_token"}') })).rejects.toMatchObject({ code: 'ACCOUNT_REAUTH_REQUIRED' })
  })
})
