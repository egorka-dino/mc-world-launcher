import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AccountCore, DEVICE_TTL_MS } from '../../coordinator/src/account'
import type { LinkSocket, LinkSocketMeta } from '../../coordinator/src/account'
import type { RoomSocket } from '../../coordinator/src/room'
import { LINK_KEEP_MS, LINK_MAX_AGE_MS, LINK_RUN_MS, LINK_STALE_MS, LINK_TICKET_TTL_MS } from '@shared/linkProtocol'
import type { ToLauncher } from '@shared/linkProtocol'

class FakeSocket implements RoomSocket {
  sent: ToLauncher[] = []
  closed: number | null = null
  send(text: string) { this.sent.push(JSON.parse(text) as ToLauncher) }
  close(code: number) { this.closed = code }
  actions() { return this.sent.filter((m) => m.t === 'action') }
}
const ACCOUNT = 'a'.repeat(64), DEVICE = randomUUID(), SERVER = randomUUID()
const server = (id = SERVER, over = {}) => ({ id, name: 'Мир', version: '26.3', type: 'vanilla', status: 'running', players: ['Steve'], maxPlayers: 8, ...over })

function make() {
  const data = new Map<string, unknown>(), live: LinkSocket[] = []
  let now = 1_000_000
  const core = new AccountCore({
    storage: {
      get: async <T,>(k: string) => structuredClone(data.get(k)) as T | undefined, put: async (k, v) => void data.set(k, structuredClone(v)), delete: async (k) => data.delete(k),
      list: async <T,>({ prefix }: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T])),
    },
    sockets: () => live.filter((s) => (s.ws as FakeSocket).closed === null),
    now: () => now, randomToken: () => randomBytes(18).toString('base64url'), sha256: async (t) => createHash('sha256').update(t).digest('hex'),
  })
  const connect = async (servers: object[] = [server()], device = DEVICE) => {
    const ws = new FakeSocket(), meta: LinkSocketMeta = { role: 'launcher', device, account: ACCOUNT, openedAt: now }
    live.push({ ws, meta, lastPing: null })
    await core.opened(ws, meta)
    await core.message(ws, meta, JSON.stringify({ t: 'servers', servers }))
    const say = (message: object) => core.message(ws, meta, JSON.stringify(message))
    return { ws, meta, say, drop: async () => { ws.closed = 1006; await core.closed(meta) } }
  }
  const act = (over = {}) => core.act({ id: randomUUID(), serverId: SERVER, ttlMs: 60_000, action: { kind: 'server.start' }, ...over })
  return { core, data, live, connect, act, tick: (ms: number) => { now += ms } }
}

describe('the link of an account', () => {
  it('lets a launcher in once per ticket and only for a minute', async () => {
    const m = make(), made = await m.core.ticket(DEVICE)
    if (!made.ok) throw new Error('no ticket')
    expect(JSON.stringify([...m.data])).not.toContain(made.value.ticket)
    expect(await m.core.redeem(made.value.ticket)).toEqual({ ok: true, value: { device: DEVICE } })
    expect(await m.core.redeem(made.value.ticket)).toMatchObject({ ok: false, status: 401 })
    const late = await m.core.ticket(DEVICE)
    m.tick(LINK_TICKET_TTL_MS + 1)
    expect(await m.core.redeem(late.ok ? late.value.ticket : '')).toMatchObject({ ok: false })
    expect(await m.core.ticket('../x')).toMatchObject({ ok: false, status: 400 })
  })

  it('shows the servers, and keeps them as «offline» when the launcher is closed or silent', async () => {
    const m = make(), launcher = await m.connect()
    expect((await m.core.servers()).servers).toMatchObject([{ id: SERVER, status: 'running', players: ['Steve'] }])
    m.tick(LINK_STALE_MS + 1)
    expect((await m.core.servers()).servers).toMatchObject([{ status: 'offline', players: [] }])
    m.live[0]!.lastPing = 1_000_000 + LINK_STALE_MS
    expect((await m.core.servers()).servers).toMatchObject([{ status: 'running' }])
    await launcher.drop()
    expect((await m.core.servers()).servers).toMatchObject([{ status: 'offline' }])
  })

  it('refuses a list that is not one', async () => {
    const m = make()
    await m.connect([server(SERVER, { players: ['x'.repeat(40)] })])
    expect((await m.core.servers()).servers).toEqual([])
  })

  it('does not let anybody reach a server that is not of this account', async () => {
    const m = make(), launcher = await m.connect()
    expect(await m.act({ serverId: randomUUID() })).toMatchObject({ ok: false, status: 404 })
    expect(launcher.ws.actions()).toEqual([])
  })

  it('delivers an action, keeps its first result and never sends a repeated question twice', async () => {
    const m = make(), launcher = await m.connect(), id = randomUUID()
    expect(await m.act({ id })).toEqual({ ok: true, value: { id, state: 'sent' } })
    expect(await m.act({ id })).toEqual({ ok: true, value: { id, state: 'sent' } })
    expect(launcher.ws.actions()).toMatchObject([{ id, serverId: SERVER, action: { kind: 'server.start' } }])
    // The same id cannot become another action.
    expect(await m.act({ id, action: { kind: 'server.stop' } })).toMatchObject({ ok: false, status: 409 })
    const waiting = m.core.wait(id, 5000)
    await launcher.say({ t: 'result', id, result: { ok: true, value: { lines: ['x'] } } })
    expect(await waiting).toMatchObject({ value: { state: 'done', result: { ok: true, value: { lines: ['x'] } } } })
    await launcher.say({ t: 'result', id, result: { ok: false, error: 'FAILED' } })
    expect(await m.core.state(id)).toMatchObject({ value: { result: { ok: true } } })
  })

  it('sends an unanswered action again to the reconnected launcher, but not an answered one', async () => {
    const m = make(), first = await m.connect(), open = randomUUID(), done = randomUUID()
    await m.act({ id: open }); await m.act({ id: done })
    await first.say({ t: 'result', id: done, result: { ok: true, value: {} } })
    const second = await m.connect()
    expect(first.ws.closed).toBe(4000)
    expect(second.ws.actions().map((a) => a.t === 'action' && a.id)).toEqual([open])
  })

  it('an action nobody took in time is over, a started one may finish later', async () => {
    const m = make(), launcher = await m.connect(), lost = randomUUID(), long = randomUUID()
    await m.act({ id: lost }); await m.act({ id: long })
    await launcher.say({ t: 'started', id: long })
    m.tick(61_000)
    expect(await m.core.state(lost)).toMatchObject({ value: { state: 'done', result: { error: 'EXPIRED' } } })
    expect(await m.core.state(long)).toMatchObject({ value: { state: 'sent' } })
    m.tick(LINK_RUN_MS)
    expect(await m.core.state(long)).toMatchObject({ value: { result: { error: 'INTERRUPTED' } } })
  })

  it('says at once that the launcher is closed and leaves nothing for later', async () => {
    const m = make(), launcher = await m.connect()
    await launcher.drop()
    expect(await m.act()).toMatchObject({ value: { state: 'done', result: { error: 'LAUNCHER_OFFLINE' } } })
    expect((await m.connect()).ws.actions()).toEqual([])
  })

  it.each([{ ttlMs: 1 }, { ttlMs: 3_600_000 }, { ttlMs: Number.NaN }, { id: 'x' }, { action: { kind: 'shell.run' } }, { action: null }, { action: { kind: 'command.run', command: 'x'.repeat(70_000) } }])('refuses %j', async (over) => {
    const m = make()
    await m.connect()
    expect(await m.act(over)).toMatchObject({ ok: false, status: 400 })
  })

  it('another launcher of the account cannot answer for this one, and an old socket is not trusted', async () => {
    const m = make(), launcher = await m.connect(), other = await m.connect([], randomUUID()), id = randomUUID()
    await m.act({ id })
    await other.say({ t: 'result', id, result: { ok: true, value: {} } })
    expect(await m.core.state(id)).toMatchObject({ value: { state: 'sent' } })
    m.tick(LINK_MAX_AGE_MS + 1)
    await launcher.say({ t: 'servers', servers: [] })
    expect(launcher.ws.closed).toBe(4002)
    expect((await m.core.servers()).servers).toHaveLength(1)
  })

  it('forgets old actions and abandoned launchers', async () => {
    const m = make(), launcher = await m.connect()
    await m.act()
    await launcher.drop()
    m.tick(60_000 + LINK_KEEP_MS + 1)
    const next = (await m.core.cleanup())!
    expect(next).toBeGreaterThan(1_000_000 + DEVICE_TTL_MS)
    expect([...m.data.keys()].some((k) => k.startsWith('action:'))).toBe(false)
    m.tick(DEVICE_TTL_MS)
    expect(await m.core.cleanup()).toBeNull()
  })

  it('says when to come back: a finished command is forgotten in minutes, not in a month', async () => {
    const m = make(), launcher = await m.connect(), id = randomUUID()
    await m.core.ticket(DEVICE)
    expect(await m.core.cleanup()).toBe(1_000_000 + LINK_TICKET_TTL_MS + 1)
    await m.act({ id, action: { kind: 'command.run', command: 'give Steve minecraft:stick' } })
    await launcher.say({ t: 'result', id, result: { ok: true, value: {} } })
    m.tick(LINK_TICKET_TTL_MS + 1)
    const next = (await m.core.cleanup())!
    expect(next).toBe(1_000_000 + 60_000 + LINK_KEEP_MS + 1)
    m.tick(next - 1_000_000 - LINK_TICKET_TTL_MS - 1)
    await m.core.cleanup()
    expect([...m.data.keys()].filter((k) => !k.startsWith('device:'))).toEqual([])
  })
})
