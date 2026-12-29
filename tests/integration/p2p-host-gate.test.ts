import { createConnection, createServer } from 'node:net'
import type { AddressInfo, Server, Socket } from 'node:net'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { offlineUuid } from '../../src/core/offlineUuid'
import { refuseNickname } from '../../src/core/services/Operators'
import { GuestAgent } from '../../src/adapters/p2p/guestAgent'
import { HostAgent } from '../../src/adapters/p2p/hostAgent'
import { handshakePacket, loginStartPacket } from '../../src/adapters/p2p/mcHandshake'
import type { PeerLike, SocketLike } from '../../src/adapters/p2p/rtc'
import { FakeChannel } from '../helpers/fakeChannel'

class FakeWs implements SocketLike {
  readyState = 1
  sent: string[] = []
  onopen: SocketLike['onopen'] = null
  onclose: SocketLike['onclose'] = null
  onerror: SocketLike['onerror'] = null
  onmessage: SocketLike['onmessage'] = null
  send(text: string) { this.sent.push(text) }
  close() { this.readyState = 3 }
}

function fakePeer(): PeerLike {
  return {
    connectionState: 'new', iceConnectionState: 'new', iceGatheringState: 'new',
    onicecandidate: null, ondatachannel: null, onconnectionstatechange: null, oniceconnectionstatechange: null,
    createDataChannel: () => { throw new Error('host never creates channels') },
    createOffer: async () => ({ type: 'offer', sdp: '' }), createAnswer: async () => ({ type: 'answer', sdp: 'v=0' }),
    setLocalDescription: async () => undefined, setRemoteDescription: async () => undefined, addIceCandidate: async () => undefined,
    localDescription: { type: 'answer', sdp: 'v=0' },
    getStats: async () => ({ forEach: () => undefined }),
    close: () => undefined,
  }
}

const servers: Server[] = []
afterEach(() => { for (const s of servers.splice(0)) s.close() })

interface Who { nickname?: string; verified?: boolean; host?: string | null; ops?: string }

async function setup(mobPack = false, who: Who = {}) {
  const dir = await mkdtemp(resolve(tmpdir(), 'mcwl-gate-'))
  if (who.ops !== undefined) await writeFile(resolve(dir, 'ops.json'), who.ops)
  const accepted: Socket[] = []
  const received: Buffer[] = []
  const srv = createServer((s) => { accepted.push(s); s.on('data', (d: Buffer) => received.push(d)) })
  servers.push(srv)
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as AddressInfo).port
  const ws = new FakeWs()
  const peers: PeerLike[] = []
  const agent = new HostAgent({
    coordinatorUrl: 'https://coordinator.test', code: 'ABCDEFGH', hostToken: 't', serverPort: port, mobPack,
    hostNickname: who.host === undefined ? 'Host_1' : who.host, refuse: (host, nickname, verified) => refuseNickname(dir, host, nickname, verified),
    peer: () => { const p = fakePeer(); peers.push(p); return p },
    socket: () => ws,
    connect: (p) => createConnection({ host: '127.0.0.1', port: p }),
    log: { info: () => undefined, warn: () => undefined },
    onState: () => undefined,
  })
  agent.start()
  ws.onopen?.({})
  ws.onmessage?.({ data: JSON.stringify({ t: 'join', peer: 'p1', nickname: who.nickname ?? 'Alex_99', verified: who.verified ?? false }) })
  const open = (bytes: Uint8Array) => {
    const [guest, host] = FakeChannel.pair('mc')
    peers[0]!.ondatachannel?.({ channel: host })
    guest.send(bytes)
    return { guest, host }
  }
  const channel = (host: FakeChannel) => peers[0]!.ondatachannel?.({ channel: host })
  return { agent, accepted, received, open, channel, ws, dir }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]))

describe('host gate', () => {
  it('forwards a login whose name is the ticket nickname', async () => {
    const { agent, accepted, received, open } = await setup()
    open(join(handshakePacket(775, 'localhost', 1, 2), loginStartPacket('Alex_99')))
    await wait(150)
    expect(accepted).toHaveLength(1)
    expect(Buffer.concat(received).includes(Buffer.from('Alex_99'))).toBe(true)
    agent.stop()
  })

  it('forwards a status ping', async () => {
    const { agent, accepted, open } = await setup()
    open(handshakePacket(775, 'localhost', 1, 1))
    await wait(150)
    expect(accepted).toHaveLength(1)
    agent.stop()
  })

  it('refuses a login under somebody else\'s name before anything reaches the server', async () => {
    const { agent, accepted, open } = await setup()
    const { guest } = open(join(handshakePacket(775, 'localhost', 1, 2), loginStartPacket('Host_1')))
    await wait(150)
    expect(accepted).toHaveLength(0)
    expect(guest.readyState).toBe('closed')
    agent.stop()
  })

  it('refuses garbage', async () => {
    const { agent, accepted, open } = await setup()
    const { guest } = open(Uint8Array.from([0xfe, 0x01, 0xfa]))
    await wait(150)
    expect(accepted).toHaveLength(0)
    expect(guest.readyState).toBe('closed')
    agent.stop()
  })

  const PACK = `/mcw/${'a'.repeat(40)}.zip`
  const http = (text: string) => new TextEncoder().encode(text)

  it('lets the game take the pack with mobs, as a request written here, and nothing after it', async () => {
    const { agent, accepted, received, open } = await setup(true)
    const { guest } = open(http('GE'))
    guest.send(http(`T ${PACK} HTTP/1.1\r\nHost: evil\r\nX-Any: thing\r\n`))
    await wait(50)
    expect(accepted).toHaveLength(0)
    guest.send(http('\r\nGET /secret HTTP/1.1\r\n\r\n'))
    await wait(100)
    guest.send(http('op Steve'))
    await wait(50)
    expect(Buffer.concat(received).toString()).toBe(`GET ${PACK} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
    agent.stop()
  })

  it.each([
    ['another path', 'GET /mcw/../ops.json HTTP/1.1\r\n\r\n'], ['another method', `POST ${PACK} HTTP/1.1\r\n\r\n`], ['a query', `GET ${PACK}?a=1 HTTP/1.1\r\n\r\n`],
    ['a long request', `GET ${PACK} HTTP/1.1\r\nX: ${'a'.repeat(5000)}`],
  ])('refuses %s', async (_name, request) => {
    const { agent, accepted, open } = await setup(true)
    open(http(request))
    await wait(100)
    expect(accepted).toHaveLength(0)
    agent.stop()
  })

  it('a server without mobs gets no HTTP at all', async () => {
    const { agent, accepted, open } = await setup()
    open(http(`GET ${PACK} HTTP/1.1\r\n\r\n`))
    await wait(100)
    expect(accepted).toHaveLength(0)
    agent.stop()
  })

  const ops = (...names: string[]) => JSON.stringify(names.map((name) => ({ uuid: offlineUuid(name), name, level: 4, bypassesPlayerLimit: false })))
  const enter = async (who: Who) => {
    const m = await setup(false, who)
    const said: string[] = []
    const { guest } = m.open(join(handshakePacket(775, 'localhost', 1, 2), loginStartPacket(who.nickname ?? 'Alex_99')))
    guest.onmessage = (ev) => said.push(Buffer.from(ev.data as Uint8Array).toString('utf8'))
    await wait(100)
    return { ...m, guest, said: () => said.join('') }
  }

  // The coordinator remembers only the nickname the host had when the room was made, so these tickets are possible.
  it.each([
    ['the nickname of the host', { nickname: 'Host_1' }, /хозяина/],
    ['the nickname of the host in other letters, even confirmed', { nickname: 'hOST_1', verified: true }, /хозяина/],
    ['the nickname of an operator without an account', { nickname: 'Oper', ops: ops('Oper') }, /оператора/],
    ['any nickname without an account when nobody can read the list', { ops: '[{"uuid":' }, /оператора/],
  ])('refuses %s and says why', async (_name, who, reason) => {
    const m = await enter(who)
    expect(m.accepted).toHaveLength(0)
    expect(m.guest.readyState).toBe('closed')
    expect(m.said()).toMatch(reason)
    m.agent.stop()
  })

  it.each([
    ['an operator confirmed by MC World', { nickname: 'Oper', verified: true, ops: ops('Oper') }],
    ['a friend without rights', { ops: ops('Oper') }],
  ])('lets in %s', async (_name, who) => {
    const m = await enter(who)
    expect(m.accepted).toHaveLength(1)
    m.agent.stop()
  })

  it('an operator made in the game counts from the next login', async () => {
    const m = await enter({ ops: ops() })
    expect(m.accepted).toHaveLength(1)
    await writeFile(resolve(m.dir, 'ops.json'), ops('Alex_99'))
    m.open(join(handshakePacket(775, 'localhost', 1, 2), loginStartPacket('Alex_99')))
    await wait(100)
    expect(m.accepted).toHaveLength(1)
    m.agent.stop()
  })

  it('a friend who plays under the new nickname of the host leaves the game and cannot return', async () => {
    const m = await enter({})
    expect(m.guest.readyState).toBe('open')
    m.agent.setHostNickname('alex_99')
    expect(m.guest.readyState).toBe('closed')
    m.open(join(handshakePacket(775, 'localhost', 1, 2), loginStartPacket('Alex_99')))
    await wait(100)
    expect(m.accepted).toHaveLength(1)
    m.agent.stop()
  })

  it('pings the coordinator and answers the offer through it', async () => {
    const { agent, ws } = await setup()
    ws.onmessage?.({ data: JSON.stringify({ t: 'signal', peer: 'p1', data: { sdp: { type: 'offer', sdp: 'v=0' } } }) })
    await wait(20)
    expect(ws.sent.map((s) => JSON.parse(s))).toContainEqual({ t: 'signal', peer: 'p1', data: { sdp: { type: 'answer', sdp: 'v=0' } } })
    agent.stop()
  })
})

describe('the list of mods', () => {
  const ask = async (label = 'mods') => {
    const s = await setup()
    const [guest, host] = FakeChannel.pair(label), got: number[] = []
    let closed = false
    guest.onmessage = (ev) => got.push(...new Uint8Array(ev.data as ArrayBuffer))
    guest.onclose = () => { closed = true }
    s.channel(host)
    return { agent: s.agent, got, closed: () => closed }
  }

  it('waits for the list and goes with its length first', async () => {
    const a = await ask(), text = JSON.stringify({ v: 1, mods: ['ж'.repeat(20_000)] }), bytes = Buffer.from(text)
    await wait(20)
    expect([a.got.length, a.closed()]).toEqual([0, false])
    a.agent.setMods(text)
    await vi.waitFor(() => expect(a.got).toHaveLength(bytes.length + 4))
    expect(Buffer.from(a.got).readUInt32BE(0)).toBe(bytes.length)
    expect(Buffer.from(a.got.slice(4)).toString()).toBe(text)
  })

  it('closes the channel when there is no list, as an older launcher does with a channel it does not know', async () => {
    const none = await ask(), unknown = await ask('something')
    none.agent.setMods(null)
    await vi.waitFor(() => expect([none.closed(), unknown.closed()]).toEqual([true, true]))
  })
})

describe('the friend asks for the list of mods', () => {
  async function guest(answer: (ch: FakeChannel) => void) {
    const ws = new FakeWs(), made: { onopen: ((ev: unknown) => void) | null }[] = []
    const pc = { ...fakePeer(), createDataChannel: (label: string) => {
      const [mine, theirs] = FakeChannel.pair(label)
      made.push(mine)
      if (label === 'mods') setTimeout(() => answer(theirs), 5)
      return mine
    } }
    const agent = new GuestAgent({
      coordinatorUrl: 'https://coordinator.test', code: 'ABCDEFGH', ticket: 't', peer: () => pc, socket: () => ws, log: { info: () => undefined, warn: () => undefined }, onLost: () => undefined,
      listen: async (cb) => { const s = createServer(cb); servers.push(s); await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r())); return s },
    })
    const connected = agent.connect()
    ws.onmessage?.({ data: JSON.stringify({ t: 'welcome', peer: 'p' }) })
    await vi.waitFor(() => expect(made).toHaveLength(1))
    made[0]!.onopen?.({})
    await connected
    return agent
  }
  const length = (n: number) => { const view = new DataView(new ArrayBuffer(4)); view.setUint32(0, n); return view }

  it('puts the pieces together', async () => {
    const bytes = Buffer.from('{"имя":"длинное"}')
    const agent = await guest((ch) => { ch.send(length(bytes.length)); ch.send(bytes.subarray(0, 5)); ch.send(bytes.subarray(5)) })
    expect(await agent.mods()).toBe(bytes.toString())
  })

  it('gets nothing from an older launcher, a silent one and one that sends too much', async () => {
    expect(await (await guest((ch) => ch.close())).mods()).toBeNull()
    expect(await (await guest(() => undefined)).mods(30)).toBeNull()
    expect(await (await guest((ch) => ch.send(length(2 ** 31)))).mods()).toBeNull()
  })
})
