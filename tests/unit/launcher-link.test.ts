import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LauncherLink } from '../../src/core/services/LauncherLink'
import type { LauncherLinkDeps, LinkSocketLike } from '../../src/core/services/LauncherLink'
import { LINK_RENEW_MS } from '@shared/linkProtocol'
import type { FromLauncher, LinkResult } from '@shared/linkProtocol'

const ACCOUNT = 'a'.repeat(64), SERVER = randomUUID()
class FakeSocket implements LinkSocketLike {
  readyState = 1
  sent: FromLauncher[] = []
  onopen: LinkSocketLike['onopen'] = null
  onclose: LinkSocketLike['onclose'] = null
  onerror: LinkSocketLike['onerror'] = null
  onmessage: LinkSocketLike['onmessage'] = null
  send(text: string) { if (text === 'ping') this.onmessage?.({ data: 'pong' }); else this.sent.push(JSON.parse(text) as FromLauncher) }
  close() { this.readyState = 3 }
  say(message: object) { this.onmessage?.({ data: JSON.stringify(message) }) }
  results() { return this.sent.filter((m) => m.t === 'result') }
}

function make(data = new Map<string, unknown>(), over: Partial<LauncherLinkDeps> = {}) {
  const sockets: FakeSocket[] = [], states: string[] = []
  const account = { id: 'local-1' as string | null }
  const perform = vi.fn(async (): Promise<LinkResult> => ({ ok: true, value: {} }))
  const link = new LauncherLink({
    store: { get: <T,>(k: string) => data.get(k) as T | undefined, set: (k, v) => void data.set(k, structuredClone(v)) } as LauncherLinkDeps['store'],
    account: () => account.id,
    ticket: async () => ({ ticket: 't' }),
    socket: () => { const s = new FakeSocket(); sockets.push(s); return s },
    servers: () => [{ id: SERVER, name: 'Мир', version: '26.3', type: 'vanilla', features: [], status: 'stopped', players: [], maxPlayers: 8 }],
    perform, onState: (s) => states.push(s),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    ...over,
  })
  const open = async (owner = ACCOUNT, now = Date.now()) => {
    link.start()
    await vi.advanceTimersByTimeAsync(1)
    const s = sockets.at(-1)!
    s.onopen?.({})
    s.say({ t: 'welcome', now, account: owner })
    return s
  }
  return { link, sockets, states, account, perform, data, open }
}
const action = (over = {}) => ({ t: 'action', id: randomUUID(), serverId: SERVER, expiresAt: Date.now() + 60_000, action: { kind: 'server.start' }, ...over })
const settle = () => vi.advanceTimersByTimeAsync(1)

describe('the launcher\'s side of the link', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('is connected with stopped servers and tells about them', async () => {
    const m = make(), s = await m.open()
    expect(m.states).toEqual(['connecting', 'on'])
    expect(s.sent).toMatchObject([{ t: 'servers', servers: [{ id: SERVER, status: 'stopped' }] }])
  })

  it('performs an action once, whatever is delivered again and even after a restart', async () => {
    const m = make(), s = await m.open(), a = action()
    s.say(a); s.say(a); await settle(); s.say(a); await settle()
    expect(m.perform).toHaveBeenCalledTimes(1)
    expect(s.results()).toHaveLength(2)
    m.link.stop()
    const again = make(m.data), next = await again.open()
    next.say(a); await settle()
    expect(again.perform).not.toHaveBeenCalled()
    expect(next.results()).toMatchObject([{ id: a.id, result: { ok: true } }])
  })

  it('does not repeat an action the launcher was closed in the middle of', async () => {
    const m = make(undefined, { perform: () => new Promise(() => undefined) }), s = await m.open(), a = action()
    s.say(a); await settle()
    const again = make(m.data), next = await again.open()
    next.say(a); await settle()
    expect(again.perform).not.toHaveBeenCalled()
    expect(next.results()).toMatchObject([{ result: { ok: false, error: 'INTERRUPTED' } }])
  })

  it('refuses expired, unknown and foreign ones', async () => {
    const m = make(), s = await m.open()
    s.say(action({ expiresAt: Date.now() - 1000 })); await settle()
    s.say(action({ action: { kind: 'command.run', command: 'op Steve' } })); await settle()
    s.say(action({ serverId: randomUUID() })); await settle()
    expect(s.results().map((r) => r.t === 'result' && !r.result.ok && r.result.error)).toEqual(['EXPIRED', 'REFUSED', 'SERVER_UNKNOWN'])
    expect(m.perform).not.toHaveBeenCalled()
  })

  it('goes by the clock of the coordinator', async () => {
    const m = make(), hour = 3_600_000, s = await m.open(ACCOUNT, Date.now() - hour)
    s.say(action({ expiresAt: Date.now() - hour + 30_000 })); await settle()
    expect(m.perform).toHaveBeenCalledTimes(1)
  })

  it('an action that waited behind a long one is not performed late', async () => {
    let finish: (r: LinkResult) => void = () => undefined
    const perform = vi.fn(() => new Promise<LinkResult>((r) => { finish = r }))
    const m = make(undefined, { perform }), s = await m.open()
    s.say(action()); s.say(action({ expiresAt: Date.now() + 5000 })); await settle()
    await vi.advanceTimersByTimeAsync(10_000)
    finish({ ok: true, value: {} }); await settle()
    expect(perform).toHaveBeenCalledTimes(1)
    expect(s.results()).toMatchObject([{ result: { ok: true } }, { result: { error: 'EXPIRED' } }])
  })

  it('answers over the next link what came before the loss', async () => {
    let finish: (r: LinkResult) => void = () => undefined
    const perform = vi.fn(() => new Promise<LinkResult>((r) => { finish = r }))
    const m = make(undefined, { perform }), s = await m.open(), long = action(), next = action()
    s.say(long); s.say(next); await settle()
    s.onclose?.({ code: 1006 })
    finish({ ok: true, value: {} }); await settle()
    // The second one came in time and from the right account: it is performed and not called unknown.
    expect(perform).toHaveBeenCalledTimes(2)
    finish({ ok: true, value: {} }); await settle()
    await vi.advanceTimersByTimeAsync(4000)
    const again = m.sockets.at(-1)!
    again.onopen?.({}); again.say({ t: 'welcome', now: Date.now(), account: ACCOUNT }); again.say(long); again.say(next); await settle()
    expect(again.results()).toMatchObject([{ id: long.id, result: { ok: true } }, { id: next.id, result: { ok: true } }])
    expect(perform).toHaveBeenCalledTimes(2)
  })

  it('an action that waited while another account was selected is neither performed nor remembered', async () => {
    let finish: (r: LinkResult) => void = () => undefined
    const perform = vi.fn(() => new Promise<LinkResult>((r) => { finish = r }))
    const m = make(undefined, { perform }), s = await m.open(), waiting = action()
    s.say(action()); s.say(waiting); await settle()
    m.account.id = 'local-2'; m.link.sync()
    finish({ ok: true, value: {} }); await settle()
    expect(perform).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(m.data.get('link.journal'))).not.toContain(waiting.id)
  })

  it('a copied launcher takes a name of its own instead of fighting for the old one', async () => {
    const m = make(), s = await m.open(), name = m.data.get('link.device')
    s.onclose?.({ code: 4000 })
    expect(m.data.get('link.device')).not.toBe(name)
    await vi.advanceTimersByTimeAsync(4000)
    expect(m.sockets).toHaveLength(2)
    // Thrown out again at once: it stops trying for a long while.
    const second = m.sockets.at(-1)!
    second.onopen?.({}); second.say({ t: 'welcome', now: Date.now(), account: ACCOUNT }); second.onclose?.({ code: 4000 })
    await vi.advanceTimersByTimeAsync(14 * 60_000)
    expect(m.sockets).toHaveLength(2)
    expect(m.states.at(-1)).toBe('off')
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(m.sockets).toHaveLength(3)
  })

  it('a link that breaks right after the greeting is tried ever more rarely', async () => {
    const m = make()
    m.link.start(); await settle()
    for (let i = 0; i < 40; i++) {
      const s = m.sockets.at(-1)!
      if (s.onclose && s.readyState === 1) { s.onopen?.({}); s.say({ t: 'welcome', now: Date.now(), account: ACCOUNT }); s.onclose({ code: 1006 }) }
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(m.sockets.length).toBeLessThan(16)
  })

  it('proves the sign-in again without a break, and closes when the site says it is over', async () => {
    let over = false
    const m = make(undefined, { ticket: async () => (over ? { problem: 'denied' } : { ticket: 't' }) }), s = await m.open()
    await vi.advanceTimersByTimeAsync(LINK_RENEW_MS)
    expect(m.sockets).toHaveLength(2)
    expect(s.readyState).toBe(1)
    const next = m.sockets.at(-1)!
    next.onopen?.({}); next.say({ t: 'welcome', now: Date.now(), account: ACCOUNT })
    expect(s.readyState).toBe(3)
    expect(m.states).not.toContain('off')
    expect(m.states.filter((state) => state === 'connecting')).toHaveLength(1)
    over = true
    await vi.advanceTimersByTimeAsync(LINK_RENEW_MS)
    expect(next.readyState).toBe(3)
    expect(m.states.at(-1)).toBe('off')
  })

  it('follows the selected account and reconnects after a loss', async () => {
    const m = make(), s = await m.open()
    s.onclose?.({ code: 1006 })
    await vi.advanceTimersByTimeAsync(4000)
    expect(m.sockets).toHaveLength(2)
    m.account.id = null
    m.link.sync(); await settle()
    expect(m.states.at(-1)).toBe('off')
    expect(m.sockets.at(-1)!.readyState).toBe(3)
  })

  it('stays quiet with an older coordinator or site', async () => {
    const ticket = vi.fn(async () => ({ problem: 'unsupported' as const }))
    const m = make(undefined, { ticket })
    m.link.start(); await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(ticket).toHaveBeenCalledTimes(1)
    expect(m.states.at(-1)).toBe('off')
  })
})
