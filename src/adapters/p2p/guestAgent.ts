import type { Server, Socket } from 'node:net'
import type { FromGuest, SignalData, ToGuest } from '@shared/p2pProtocol'
import { STUN_SERVERS, describePath } from '@shared/p2pProtocol'
import type { PathInfo } from '@shared/friends'
import { iceFailureReason, selectedPath } from './diagnose'
import { MAX_FRIEND_MODS_BYTES } from '@shared/friendMods'
import { pipe, toBytes } from './pipe'
import { LocalCandidates, RemoteCandidates } from './candidates'
import type { NetDiagnostics } from './candidates'
import type { ChannelLike, NetLog, PeerFactory, PeerLike, SocketFactory, SocketLike } from './rtc'

export interface GuestAgentOptions {
  coordinatorUrl: string
  code: string
  ticket: string
  peer: PeerFactory
  socket: SocketFactory
  /** A TCP server on 127.0.0.1 with a free port; the game connects there. */
  listen(onConnection: (socket: Socket) => void): Promise<Server>
  log: NetLog
  /** After `connect()` resolved: the direct connection to the host is gone. */
  onLost(reason: string): void
  onlyCandidates?: string | undefined
  diag?: NetDiagnostics | undefined
  timeoutMs?: number
}

export class P2pError extends Error {
  constructor(readonly kind: 'coordinator' | 'ice' | 'timeout' | 'host-left', message: string, readonly vpn: string | null = null) {
    super(message)
  }
}

const wsUrl = (base: string, path: string): string => base.replace(/^http/, 'ws') + path

/**
 * The friend's side: redeems the ticket on the coordinator, offers a WebRTC connection to the host and, once the direct path
 * works, listens on a localhost port. Each TCP connection the game makes there becomes one data channel to the host.
 */
export class GuestAgent {
  private ws: SocketLike | null = null
  private pc: PeerLike | null = null
  private server: Server | null = null
  private remoteSet = false
  private readonly queued: SignalData[] = []
  private readonly local: LocalCandidates
  private readonly remote = new RemoteCandidates()
  /** The VPN or tunnel interface internet traffic goes through, when there is one (diagnostics only). */
  private vpn: string | null = null
  private readonly channels = new Set<ChannelLike>()
  private closed = false
  private connected = false

  constructor(private readonly o: GuestAgentOptions) {
    this.local = new LocalCandidates({
      send: (candidate) => this.send({ t: 'signal', data: { candidate } }),
      only: o.onlyCandidates,
    })
  }

  private reason(): string {
    return iceFailureReason(this.local, this.remote, this.vpn)
  }

  connect(): Promise<{ port: number; path: PathInfo | null }> {
    return new Promise((resolve, reject) => {
      let settled = false
      const fail = (err: P2pError) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.o.log.warn('p2p guest: could not connect', { code: this.o.code, kind: err.kind, reason: err.message })
        this.close()
        reject(err)
      }
      const timeoutMs = this.o.timeoutMs ?? 25_000
      const timer = setTimeout(() => fail(new P2pError('timeout', `no direct connection after ${timeoutMs / 1000} s; ${this.reason()}`, this.vpn)), timeoutMs)
      void this.o.diag?.env().then((env) => {
        this.vpn = env.vpn
        this.o.log.info('p2p guest: network', { code: this.o.code, internet: env.internetInterface ?? 'unknown', vpn: env.vpn ?? 'no' })
      }).catch(() => undefined)

      const ws = this.o.socket(wsUrl(this.o.coordinatorUrl, `/v1/rooms/${this.o.code}/guest?ticket=${encodeURIComponent(this.o.ticket)}`))
      this.ws = ws
      ws.onclose = (ev) => {
        this.ws = null
        if (!this.connected) fail(new P2pError(ev.code === 4001 ? 'host-left' : 'coordinator', `coordinator connection closed (${ev.code ?? '?'} ${ev.reason ?? ''})`))
      }
      ws.onerror = () => undefined
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return
        let msg: ToGuest
        try {
          msg = JSON.parse(ev.data) as ToGuest
        } catch {
          return
        }
        if (msg.t === 'welcome') void this.offer().catch((e: unknown) => fail(new P2pError('ice', `offer failed: ${String(e)}`)))
        else if (msg.t === 'signal') void this.signal(msg.data).catch((e: unknown) => fail(new P2pError('ice', `signalling failed: ${String(e)}`)))
        else if (msg.t === 'host-left') fail(new P2pError('host-left', 'the host went offline'))
      }

      this.onReady = async () => {
        if (settled) return
        const path = await selectedPath(this.pc!, this.o.diag?.interfaceOf).catch(() => null)
        try {
          this.server = await this.o.listen((socket) => this.game(socket))
        } catch (e) {
          return fail(new P2pError('ice', `could not open a local port: ${String(e)}`))
        }
        const address = this.server.address()
        const port = typeof address === 'object' && address ? address.port : 0
        settled = true
        clearTimeout(timer)
        this.connected = true
        this.o.log.info('p2p guest: connected directly', {
          code: this.o.code, path: path ? describePath(path) : 'unknown', iface: path?.iface ?? 'unknown', vpn: this.vpn ?? 'no',
          local: this.local.types.join(','), remote: this.remote.types.join(','),
        })
        // The coordinator is not needed any more.
        this.ws?.close(1000, 'connected')
        resolve({ port, path })
      }
      this.onFailed = () => fail(new P2pError('ice', this.reason(), this.vpn))
    })
  }

  private onReady: () => Promise<void> = async () => undefined
  private onFailed: () => void = () => undefined

  close(): void {
    if (this.closed) return
    this.closed = true
    this.ws?.close(1000, 'closed')
    this.ws = null
    for (const ch of this.channels) ch.close()
    this.server?.close()
    this.pc?.close()
  }

  private send(msg: FromGuest): void {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg))
  }

  private async offer(): Promise<void> {
    const pc = this.o.peer({ iceServers: [{ urls: [...STUN_SERVERS] }] })
    this.pc = pc
    pc.onicecandidate = (ev) => this.local.add(ev.candidate)
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        if (!this.connected) {
          if (pc.connectionState === 'failed') this.onFailed()
          return
        }
        if (pc.connectionState === 'disconnected') return // may recover; ICE keeps checking
        this.o.log.warn('p2p guest: connection to the host lost', { code: this.o.code, state: pc.connectionState })
        if (!this.closed) {
          this.close()
          this.o.onLost(pc.connectionState === 'failed' ? 'connection lost' : 'closed')
        }
      }
    }
    const ctl = pc.createDataChannel('ctl', { ordered: true })
    ctl.onopen = () => void this.onReady()
    ctl.onclose = () => {
      if (this.connected && !this.closed) {
        this.close()
        this.o.onLost('the host closed the connection')
      }
    }
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    const local = pc.localDescription
    if (local) this.send({ t: 'signal', data: { sdp: { type: 'offer', sdp: local.sdp } } })
  }

  private async signal(data: SignalData): Promise<void> {
    const pc = this.pc
    if (!pc) return
    if ('sdp' in data) {
      if (data.sdp.type !== 'answer') return
      await pc.setRemoteDescription(data.sdp)
      this.remoteSet = true
      for (const q of this.queued.splice(0)) await this.add(pc, q)
    } else if (!this.remoteSet) {
      this.queued.push(data)
    } else {
      await this.add(pc, data)
    }
  }

  private async add(pc: PeerLike, data: SignalData): Promise<void> {
    if (!('candidate' in data)) return
    if (data.candidate) this.remote.add(data.candidate.candidate)
    await pc.addIceCandidate(data.candidate).catch((e: unknown) => this.o.log.warn('p2p guest: bad remote candidate', { error: String(e) }))
  }

  /** The host's list of mods for friends, as it came. null — an older launcher closes the channel it does not know. */
  mods(timeoutMs = 45_000): Promise<string | null> {
    const pc = this.pc
    if (!pc || this.closed) return Promise.resolve(null)
    return new Promise((resolve) => {
      const ch = pc.createDataChannel('mods', { ordered: true }), parts: Uint8Array[] = []
      ch.binaryType = 'arraybuffer'
      this.channels.add(ch)
      let size = 0, length = -1
      const finish = (text: string | null, why?: string) => {
        clearTimeout(timer)
        ch.onclose = null
        ch.onmessage = null
        this.channels.delete(ch)
        ch.close()
        this.o.log.info('p2p guest: mods of the server', { code: this.o.code, answer: why ?? `${size} bytes` })
        resolve(text)
      }
      const timer = setTimeout(() => finish(null, 'no answer'), timeoutMs)
      ch.onclose = () => finish(null, 'no list')
      ch.onmessage = (ev) => {
        const bytes = toBytes(ev.data)
        if (!bytes) return
        if (length < 0) {
          length = bytes.length === 4 ? new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) : Infinity
          if (length > MAX_FRIEND_MODS_BYTES) finish(null, 'too long')
          return
        }
        parts.push(bytes)
        size += bytes.length
        if (size >= length) finish(size === length ? Buffer.concat(parts).toString('utf8') : null)
      }
    })
  }

  /** One TCP connection of the local game: a new data channel to the host. */
  private game(socket: Socket): void {
    const pc = this.pc
    if (!pc || this.closed) return void socket.destroy()
    socket.pause()
    const ch = pc.createDataChannel('mc', { ordered: true })
    ch.binaryType = 'arraybuffer'
    this.channels.add(ch)
    const early = () => ch.close()
    socket.once('close', early)
    ch.onopen = () => {
      socket.off('close', early)
      pipe(socket, ch, { onClose: () => this.channels.delete(ch) })
    }
    ch.onclose = () => {
      this.channels.delete(ch)
      socket.destroy()
    }
  }
}
