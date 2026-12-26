import { createServer } from 'node:net'
import type { Server, Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { packet } from '../../src/adapters/p2p/mcHandshake'
import { MAX_STATUS_BYTES, checkIcon, parseStatus, pingServer, readStatus, resolveServer } from '../../src/adapters/servers/serverPing'
import type { SrvLookup } from '../../src/adapters/servers/serverPing'
import { isLoopback, parseServerAddress, splitAddress } from '../../src/shared/servers'

const varInt = (v: number): number[] => (v < 0x80 ? [v] : [(v & 0x7f) | 0x80, ...varInt(v >>> 7)])
const reply = (json: string): Buffer => {
  const text = Buffer.from(json)
  return Buffer.from(packet(0x00, [...varInt(text.length), ...text]))
}
const png = (width = 64, height = 64, padding = 0): string => {
  const b = Buffer.alloc(33 + padding)
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20)
  return `data:image/png;base64,${b.toString('base64')}`
}
const STATUS = { version: { name: 'Paper 1.21.11', protocol: 774 }, players: { online: 3, max: 20, sample: [] }, favicon: png(), description: 'x' }

const servers: Server[] = [], sockets = new Set<Socket>()
afterEach(async () => {
  for (const s of sockets) s.destroy()
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))))
})
async function serve(answer: (socket: Socket, asked: Buffer) => void): Promise<string> {
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => undefined)
    socket.once('data', (asked) => answer(socket, asked))
  })
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return `127.0.0.1:${(server.address() as { port: number }).port}`
}

describe('server addresses', () => {
  it.each([
    ['play.example.com', 'play.example.com'],
    ['  Play.Example.com:25565 ', 'play.example.com'],
    ['play.example.com:25570', 'play.example.com:25570'],
    ['192.168.1.5:1', '192.168.1.5:1'],
    ['Geyser_craft.exaroton.me', 'geyser_craft.exaroton.me'],
    ['майнкрафт.рф:3000', 'xn--80aa0aehiwrr.xn--p1ai:3000'],
  ])('%j → %j', (text, address) => expect(parseServerAddress(text)).toBe(address))

  it.each(['', ' ', '-x', '--quickPlayPath', 'a b', 'a.example -Dx', 'http://a.example', 'a.example/x', 'user@a.example', 'a..example', '.a', 'a.example:', 'a.example:0', 'a.example:65536', 'a.example:-1', 'a.example:1:2', '[::1]', '::1', 'a\u0000b', 'а/б.рф', 'а?.рф', `${'a'.repeat(64)}.example`, `${'a.'.repeat(130)}a`])('refuses %j', (text) => {
    expect(parseServerAddress(text)).toBeNull()
  })

  it('splits an address and knows this computer', () => {
    expect(splitAddress('a.example')).toEqual({ host: 'a.example', port: 25565 })
    expect(splitAddress('a.example:1')).toEqual({ host: 'a.example', port: 1 })
    for (const a of ['localhost', 'localhost:25599', '127.0.0.1:44444', '127.1.2.3', '0.0.0.0:1']) expect(isLoopback(a)).toBe(true)
    for (const a of ['192.168.0.2', 'localhost.example', '127.example']) expect(isLoopback(a)).toBe(false)
  })
})

describe('SRV records', () => {
  const srv = (...records: [string, number, number, number][]): SrvLookup => vi.fn(async () => records.map(([name, port, priority, weight]) => ({ name, port, priority, weight })))

  it('the default port follows the record with the lowest priority', async () => {
    const lookup = srv(['b.example', 2, 10, 0], ['Node-1.example.', 30001, 0, 5], ['c.example', 3, 0, 1])
    expect(await resolveServer('play.example', lookup)).toEqual({ host: 'node-1.example', port: 30001 })
    expect(lookup).toHaveBeenCalledExactlyOnceWith('_minecraft._tcp.play.example')
  })

  it('a typed port and a bare IP ask nothing', async () => {
    const lookup = srv(['x.example', 1, 0, 0])
    expect(await resolveServer('play.example:25570', lookup)).toEqual({ host: 'play.example', port: 25570 })
    expect(await resolveServer('10.0.0.1', lookup)).toEqual({ host: '10.0.0.1', port: 25565 })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('a record is untrusted: an argument-like host or a bad port is skipped; a failed lookup leaves the address', async () => {
    const typed = { host: 'play.example', port: 25565 }
    expect(await resolveServer('play.example', srv(['--accessToken', 1, 0, 0], ['a b', 1, 0, 0], ['ok.example', 0, 0, 0], ['ok.example', 70000, 0, 0]))).toEqual(typed)
    expect(await resolveServer('play.example', async () => { throw new Error('ENOTFOUND') })).toEqual(typed)
  })
})

describe('Server List Ping', () => {
  it('asks for the status only, without a nickname, and reads the answer even in pieces', async () => {
    let question: Buffer = Buffer.alloc(0)
    const address = await serve((socket, asked) => {
      question = asked
      const bytes = reply(JSON.stringify({ ...STATUS, enforcesSecureChat: true }))
      socket.write(bytes.subarray(0, 1))
      setTimeout(() => socket.write(bytes.subarray(1, 40)), 10)
      setTimeout(() => socket.write(bytes.subarray(40)), 20)
    })
    const ping = await pingServer(address, { protocol: 777 })
    expect(ping).toEqual({ protocol: 774, versionName: 'Paper 1.21.11', players: { online: 3, max: 20 }, icon: STATUS.favicon, checksLicense: true, target: splitAddress(address) })
    // handshake with next state 1 (status), then the empty status request, nothing else
    expect([...question.subarray(-3)]).toEqual([1, 1, 0])
  })

  it.each([
    ['not JSON', reply('{"version"')],
    ['an array', reply('[]')],
    ['another packet', Buffer.from(packet(0x01, [1, 0x7b]))],
    ['a legacy or HTTP answer', Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n')],
    ['a promise of too much', Buffer.from([...varInt(MAX_STATUS_BYTES + 1), 0])],
    ['an endless length', Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff])],
    ['a text longer than its packet', Buffer.from([4, 0, 100, 0x7b, 0x7d])],
  ])('rejects %s', async (_name, bytes) => {
    const address = await serve((socket) => { socket.end(bytes) })
    await expect(pingServer(address, { protocol: 777, timeoutMs: 2000 })).rejects.toThrow()
  })

  it('stops at the deadline, however slowly the answer trickles in, and closes the connection', async () => {
    let closed = false
    const address = await serve((socket) => {
      const bytes = reply(JSON.stringify(STATUS))
      let at = 0
      const timer = setInterval(() => socket.write(bytes.subarray(at, ++at)), 20)
      socket.on('close', () => { clearInterval(timer); closed = true })
    })
    const start = Date.now()
    await expect(pingServer(address, { protocol: 777, timeoutMs: 200 })).rejects.toThrow('in time')
    expect(Date.now() - start).toBeLessThan(1500)
    await vi.waitFor(() => expect(closed).toBe(true))
  })

  it('a closed port and a silent close reject', async () => {
    const address = await serve((socket) => socket.end())
    await expect(pingServer(address, { protocol: 777 })).rejects.toThrow('closed')
    await new Promise((done) => servers.splice(0)[0]!.close(done))
    await expect(pingServer(address, { protocol: 777 })).rejects.toThrow()
  })

  it('one odd field does not hide the others', () => {
    expect(parseStatus('{}')).toEqual({ protocol: -1, versionName: '', players: null, icon: null, checksLicense: false })
    expect(parseStatus(JSON.stringify({ version: { name: 5, protocol: 767 }, players: { online: -1, max: 5 }, favicon: 7, enforcesSecureChat: 'yes' }))).toEqual({ protocol: 767, versionName: '', players: null, icon: null, checksLicense: false })
    expect(parseStatus(JSON.stringify({ version: { name: 'a'.repeat(5000), protocol: 1 } })).versionName).toHaveLength(200)
  })

  it('an icon is a 64 × 64 PNG of a reasonable size or nothing', () => {
    expect(checkIcon(png())).toBe(png())
    expect(checkIcon(png().replace(/(.{40})/, '$1\n'))).toBe(png())
    for (const bad of [null, '', 'https://a.example/x.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,PHN2Zz4=', png(4096, 4096), png(64, 64, 60_000), `${png()}" onerror="x`]) expect(checkIcon(bad)).toBeNull()
  })

  it('waits for the whole packet', () => {
    const bytes = reply('{"a":1}')
    for (let cut = 0; cut < bytes.length; cut++) expect(readStatus(bytes.subarray(0, cut))).toBeNull()
    expect(readStatus(bytes)).toBe('{"a":1}')
  })
})
