import { createHash, randomBytes } from 'node:crypto'
import { createConnection, createServer } from 'node:net'
import type { AddressInfo, Server, Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { CHUNK_BYTES, pipe } from '../../src/adapters/p2p/pipe'
import { FakeChannel } from '../helpers/fakeChannel'

const servers: Server[] = []
afterEach(() => {
  for (const s of servers.splice(0)) s.close()
})

function listen(onConnection: (s: Socket) => void): Promise<number> {
  return new Promise((resolve) => {
    const srv = createServer(onConnection)
    servers.push(srv)
    srv.listen(0, '127.0.0.1', () => resolve((srv.address() as AddressInfo).port))
  })
}

/** game ⇄ [guest socket ⇄ channel] ⇄ [channel ⇄ host socket] ⇄ server, like the real path but with an in-memory channel. */
async function tunnel(onServerSocket: (s: Socket) => void, drainBytes?: number) {
  const [guestCh, hostCh] = FakeChannel.pair('mc', drainBytes)
  const serverPort = await listen(onServerSocket)
  const guestPort = await listen((gameSide) => {
    // Like the real host, which only reads the channel once its server connection is up: attach both ends together.
    gameSide.pause()
    const toServer = createConnection({ host: '127.0.0.1', port: serverPort })
    toServer.once('connect', () => {
      pipe(toServer, hostCh)
      pipe(gameSide, guestCh)
    })
  })
  const game = createConnection({ host: '127.0.0.1', port: guestPort })
  await new Promise((r) => game.once('connect', r))
  return { game, guestCh, hostCh }
}

describe('TCP ⇄ data channel pipe', () => {
  it('carries 8 MB both ways intact', async () => {
    const payload = randomBytes(8 * 1024 * 1024)
    const { game } = await tunnel((s) => s.pipe(s)) // echo server
    const chunks: Buffer[] = []
    let got = 0
    const done = new Promise<void>((resolve) => game.on('data', (c: Buffer) => {
      chunks.push(c)
      got += c.length
      if (got >= payload.length) resolve()
    }))
    game.write(payload)
    await done
    expect(createHash('sha256').update(Buffer.concat(chunks)).digest('hex')).toBe(createHash('sha256').update(payload).digest('hex'))
    game.destroy()
  }, 30_000)

  it('pauses the socket while the channel buffer is full (slow link)', async () => {
    const payload = randomBytes(6 * 1024 * 1024)
    let serverSocket: Socket | undefined
    // A slow link: 64 KiB per tick; the server pushes 6 MB at once.
    const { game, hostCh } = await tunnel((s) => {
      serverSocket = s
      s.write(payload)
    }, 64 * 1024)
    let got = 0
    await new Promise<void>((resolve) => game.on('data', (c: Buffer) => {
      got += c.length
      if (got >= payload.length) resolve()
    }))
    expect(got).toBe(payload.length)
    // never much more than the high-water mark plus one socket read in flight
    expect(hostCh.maxBuffered).toBeLessThan(1024 * 1024 + 128 * 1024)
    expect(serverSocket).toBeDefined()
    game.destroy()
  }, 30_000)

  it('closing either end closes the whole path', async () => {
    let serverSide: Socket | undefined
    const serverClosed = new Promise<void>((resolve) => {
      void tunnel((s) => {
        serverSide = s
        s.on('close', () => resolve())
        s.resume()
      }).then(({ game }) => setTimeout(() => game.destroy(), 50))
    })
    await serverClosed
    expect(serverSide?.destroyed).toBe(true)
  })

  it('splits large writes into small channel messages', async () => {
    const sizes: number[] = []
    const [a, b] = FakeChannel.pair()
    b.onmessage = (ev) => sizes.push((ev.data as ArrayBuffer).byteLength)
    const port = await listen((s) => s.end(randomBytes(100_000)))
    const sock = createConnection({ host: '127.0.0.1', port })
    await new Promise((r) => sock.once('connect', r))
    pipe(sock, a)
    await new Promise((r) => setTimeout(r, 200))
    expect(sizes.reduce((x, y) => x + y, 0)).toBe(100_000)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(CHUNK_BYTES)
  })
})
