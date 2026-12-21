import { createHash, randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { RoomCore } from '../../coordinator/src/room'
import type { LiveSocket, RoomEnv, RoomSocket, SocketMeta } from '../../coordinator/src/room'
import { HOST_STALE_MS, TICKET_TTL_MS, normalizeInviteCode } from '@shared/p2pProtocol'

class FakeSocket implements RoomSocket {
  sent: unknown[] = []
  closed: { code: number; reason: string } | null = null
  send(text: string) {
    this.sent.push(JSON.parse(text))
  }
  close(code: number, reason: string) {
    this.closed = { code, reason }
  }
}

function makeRoom(verify: (token: string) => Promise<string | null> = async () => null) {
  const data = new Map<string, unknown>()
  const live: LiveSocket[] = []
  let now = 1_000_000
  const env: RoomEnv = {
    storage: {
      get: async <T,>(k: string) => data.get(k) as T | undefined,
      put: async (k, v) => void data.set(k, v),
      delete: async (k) => data.delete(k),
      deleteAll: async () => data.clear(),
    },
    sockets: () => live.filter((s) => !(s.ws as FakeSocket).closed),
    now: () => now,
    randomToken: () => randomBytes(18).toString('base64url'),
    sha256: async (t) => createHash('sha256').update(t).digest('hex'),
    verifyAccount: verify,
  }
  const core = new RoomCore(env)
  const connect = (meta: SocketMeta) => {
    const ws = new FakeSocket()
    live.push({ ws, meta, lastPing: null })
    core.opened(ws, meta)
    return ws
  }
  return { core, data, live, connect, tick: (ms: number) => (now += ms), now: () => now }
}

const room = { name: 'Мир', version: '26.3', type: 'vanilla', hostNickname: 'Host_1' }

describe('coordinator room', () => {
  let r: ReturnType<typeof makeRoom>
  let hostToken: string
  beforeEach(async () => {
    r = makeRoom()
    const created = await r.core.create('ABCDEFGH', room)
    if (!created.ok) throw new Error('create failed')
    hostToken = created.value.hostToken
  })

  it('stores only a hash of the host token and rejects a second create', async () => {
    expect(JSON.stringify([...r.data.values()])).not.toContain(hostToken)
    expect(await r.core.create('ABCDEFGH', room)).toMatchObject({ ok: false, error: 'exists' })
    expect(await r.core.create('X', { ...room, hostNickname: 'no spaces' })).toMatchObject({ ok: false, error: 'bad_request' })
  })

  it('is online only while the host socket is connected and pinging', async () => {
    expect((await r.core.info())).toMatchObject({ ok: true, value: { online: false, hostNickname: 'Host_1' } })
    expect(await r.core.checkHost('wrong')).toMatchObject({ ok: false, error: 'unauthorized' })
    expect((await r.core.checkHost(hostToken)).ok).toBe(true)
    r.connect({ role: 'host', openedAt: r.now() })
    expect(r.core.hostOnline()).toBe(true)
    r.tick(HOST_STALE_MS + 1)
    expect(r.core.hostOnline()).toBe(false)
    r.live[0]!.lastPing = r.now()
    expect(r.core.hostOnline()).toBe(true)
  })

  it('refuses tickets while the host is offline', async () => {
    expect(await r.core.ticket({ nickname: 'Alex' })).toMatchObject({ ok: false, error: 'host_offline' })
  })

  describe('with the host online', () => {
    let host: FakeSocket
    beforeEach(() => {
      host = r.connect({ role: 'host', openedAt: r.now() })
    })

    it('issues one-time tickets and introduces the guest to the host', async () => {
      const t = await r.core.ticket({ nickname: 'Alex' })
      if (!t.ok) throw new Error(t.error)
      expect(t.value).toMatchObject({ nickname: 'Alex', verified: false })
      const redeemed = await r.core.redeem(t.value.ticket)
      if (!redeemed.ok) throw new Error(redeemed.error)
      expect(await r.core.redeem(t.value.ticket)).toMatchObject({ ok: false, error: 'unauthorized' })
      const guest = r.connect(redeemed.value)
      expect(guest.sent).toEqual([{ t: 'welcome', peer: redeemed.value.peer }])
      expect(host.sent).toEqual([{ t: 'join', peer: redeemed.value.peer, nickname: 'Alex', verified: false }])
    })

    it('expires tickets', async () => {
      const t = await r.core.ticket({ nickname: 'Alex' })
      if (!t.ok) throw new Error(t.error)
      r.tick(TICKET_TTL_MS + 1)
      r.live[0]!.lastPing = r.now()
      expect(await r.core.redeem(t.value.ticket)).toMatchObject({ ok: false, error: 'unauthorized' })
    })

    it('relays signalling only between the host and the addressed guest', async () => {
      const a = r.connect({ role: 'guest', peer: 'pa', nickname: 'A_a', verified: false, openedAt: r.now() })
      const b = r.connect({ role: 'guest', peer: 'pb', nickname: 'B_b', verified: false, openedAt: r.now() })
      const offer = { sdp: { type: 'offer', sdp: 'v=0' } }
      r.core.message(a, r.live[1]!.meta, JSON.stringify({ t: 'signal', data: offer }))
      expect(host.sent.at(-1)).toEqual({ t: 'signal', peer: 'pa', data: offer })
      const answer = { sdp: { type: 'answer', sdp: 'v=0' } }
      r.core.message(host, r.live[0]!.meta, JSON.stringify({ t: 'signal', peer: 'pb', data: answer }))
      expect(b.sent.at(-1)).toEqual({ t: 'signal', data: answer })
      expect(a.sent).toHaveLength(1)
      // malformed signals are dropped
      r.core.message(a, r.live[1]!.meta, JSON.stringify({ t: 'signal', data: { sdp: { type: 'rollback' } } }))
      expect(host.sent.at(-1)).toEqual({ t: 'signal', peer: 'pa', data: offer })
      r.core.message(host, r.live[0]!.meta, JSON.stringify({ t: 'kick', peer: 'pa' }))
      expect(a.closed?.code).toBe(4003)
    })

    it('tells guests when the host leaves and the host when a guest leaves', () => {
      const a = r.connect({ role: 'guest', peer: 'pa', nickname: 'A_a', verified: false, openedAt: r.now() })
      r.core.closed(r.live[1]!.meta)
      expect(host.sent.at(-1)).toEqual({ t: 'leave', peer: 'pa' })
      host.close(1000, '')
      r.core.closed({ role: 'host', openedAt: 0 })
      expect(a.sent.at(-1)).toEqual({ t: 'host-left' })
      expect(a.closed?.code).toBe(4001)
    })

    it('never lets a guest use the host nickname or a name already in the room', async () => {
      expect(await r.core.ticket({ nickname: 'host_1' })).toMatchObject({ ok: false, error: 'name_taken' })
      r.connect({ role: 'guest', peer: 'pa', nickname: 'Alex', verified: false, openedAt: r.now() })
      expect(await r.core.ticket({ nickname: 'ALEX' })).toMatchObject({ ok: false, error: 'name_taken' })
    })
  })

  it('takes the nickname from MC World and then reserves it for verified tickets', async () => {
    r = makeRoom(async (token) => (token === 'good' ? 'Steve' : null))
    await r.core.create('ABCDEFGH', room)
    r.connect({ role: 'host', openedAt: r.now() })
    expect(await r.core.ticket({ nickname: 'Whoever', mcworldToken: 'bad' })).toMatchObject({ ok: false, error: 'account_invalid' })
    expect(await r.core.ticket({ nickname: 'Whoever', mcworldToken: 'good' })).toMatchObject({ ok: true, value: { nickname: 'Steve', verified: true } })
    expect(await r.core.ticket({ nickname: 'Steve' })).toMatchObject({ ok: false, error: 'name_taken' })
  })

  it('deletes the room only for the host', async () => {
    expect(await r.core.remove('nope')).toMatchObject({ ok: false, error: 'unauthorized' })
    expect(await r.core.remove(hostToken)).toMatchObject({ ok: true })
    expect(await r.core.info()).toMatchObject({ ok: false, error: 'not_found' })
  })
})

describe('invite codes', () => {
  it('accepts codes typed in any form and links that end in a code', () => {
    expect(normalizeInviteCode('abcd-efgh')).toBe('ABCDEFGH')
    expect(normalizeInviteCode(' ABCD EFGH ')).toBe('ABCDEFGH')
    expect(normalizeInviteCode('https://x.workers.dev/j/ABCD-EFGH')).toBe('ABCDEFGH')
    expect(normalizeInviteCode('mcworld-launcher://friends/join?code=ABCDEFGH')).toBe('ABCDEFGH')
    expect(normalizeInviteCode('ABCDEFG0')).toBeNull() // 0 is not in the alphabet
    expect(normalizeInviteCode('ABC')).toBeNull()
  })
})
