import { createConnection, createServer } from 'node:net'
import type { AddressInfo, Server, Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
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

async function setup(mobPack = false) {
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
    peer: () => { const p = fakePeer(); peers.push(p); return p },
    socket: () => ws,
    connect: (p) => createConnection({ host: '127.0.0.1', port: p }),
    log: { info: () => undefined, warn: () => undefined },
    onState: () => undefined,
  })
  agent.start()
  ws.onopen?.({})
  ws.onmessage?.({ data: JSON.stringify({ t: 'join', peer: 'p1', nickname: 'Alex_99', verified: false }) })
  const open = (bytes: Uint8Array) => {
    const [guest, host] = FakeChannel.pair('mc')
    peers[0]!.ondatachannel?.({ channel: host })
    guest.send(bytes)
    return { guest, host }
  }
  return { agent, accepted, received, open, ws }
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

  it('pings the coordinator and answers the offer through it', async () => {
    const { agent, ws } = await setup()
    ws.onmessage?.({ data: JSON.stringify({ t: 'signal', peer: 'p1', data: { sdp: { type: 'offer', sdp: 'v=0' } } }) })
    await wait(20)
    expect(ws.sent.map((s) => JSON.parse(s))).toContainEqual({ t: 'signal', peer: 'p1', data: { sdp: { type: 'answer', sdp: 'v=0' } } })
    agent.stop()
  })
})
