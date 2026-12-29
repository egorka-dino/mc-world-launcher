import type { Socket } from 'node:net'
import { HOST_PING_MS, PING } from '@shared/p2pProtocol'
import type { FromHost, SignalData, ToHost } from '@shared/p2pProtocol'
import { STUN_SERVERS, describePath } from '@shared/p2pProtocol'
import type { HostedPeer } from '@shared/friends'
import type { NicknameRefusal } from '@core/services/Operators'
import { inspectHandshake, loginDisconnectPacket } from './mcHandshake'
import { iceFailureReason, selectedPath } from './diagnose'
import { CHUNK_BYTES, pipe, toBytes } from './pipe'
import { LocalCandidates, RemoteCandidates } from './candidates'
import type { NetDiagnostics } from './candidates'
import type { ChannelLike, NetLog, PeerFactory, PeerLike, SocketFactory, SocketLike } from './rtc'

export interface HostAgentOptions {
  coordinatorUrl: string
  code: string
  hostToken: string
  /** Port of the local Minecraft server on 127.0.0.1. */
  serverPort: number
  /** The server gives friends the resource pack with its mobs from the game port. */
  mobPack?: boolean | undefined
  /** The player of this launcher: no friend may play under this nickname. */
  hostNickname: string | null
  /** Whether a nickname gives rights on the server that this friend has not proved to own. */
  refuse(host: string | null, nickname: string, verified: boolean): Promise<NicknameRefusal | null>
  peer: PeerFactory
  socket: SocketFactory
  connect(port: number): Socket
  log: NetLog
  onState(state: { online: boolean; peers: HostedPeer[] }): void
  /** Test builds only: drop local ICE candidates of other types (to force and measure the STUN path on one machine). */
  onlyCandidates?: string | undefined
  diag?: NetDiagnostics | undefined
  connectTimeoutMs?: number
  maxChannelsPerPeer?: number
}

interface PeerState {
  info: HostedPeer
  pc: PeerLike
  remoteSet: boolean
  queued: SignalData[]
  local: LocalCandidates
  remote: RemoteCandidates
  vpn: string | null
  channels: Set<ChannelLike>
  timer: ReturnType<typeof setTimeout> | undefined
}

/** Shown by the friend's game. */
const REFUSED: Record<NicknameRefusal, string> = {
  host: 'Это ник хозяина сервера. Выбери в лаунчере другой ник.',
  operator: 'Это ник оператора сервера. Войди в лаунчере в свой аккаунт MC World и зайди снова.',
}

const wsUrl = (base: string, path: string): string => base.replace(/^http/, 'ws') + path

/**
 * The host side: keeps the room's coordinator connection (that is what makes the server "online" for friends), answers each
 * friend's WebRTC offer with its own peer connection, and pipes every Minecraft connection that friend opens to the local server
 * after checking that the Login Start name is the nickname the coordinator's ticket was issued for, and that it does not give
 * somebody else's rights (`refuse`).
 */
export class HostAgent {
  private ws: SocketLike | null = null
  private ping: ReturnType<typeof setInterval> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private backoff = 1000
  private stopped = false
  private online = false
  private readonly peers = new Map<string, PeerState>()

  private hostNickname: string | null
  /** The list of mods for friends; undefined — still being made. */
  private mods: string | null | undefined
  private readonly asking = new Set<ChannelLike>()

  constructor(private readonly o: HostAgentOptions) {
    this.hostNickname = o.hostNickname
  }

  /** The host plays under another nickname from now on; a friend who has been playing under it leaves the game. */
  setHostNickname(nickname: string | null): void {
    this.hostNickname = nickname
    for (const p of this.peers.values()) {
      if (p.info.nickname.toLowerCase() !== nickname?.toLowerCase()) continue
      for (const ch of p.channels) ch.close()
    }
  }

  setMods(mods: string | null): void {
    this.mods = mods
    for (const ch of this.asking) this.tellMods(ch)
    this.asking.clear()
  }

  /** The length of the text in four bytes, then the text in pieces. Without a list the channel just closes, as in a launcher that knows nothing about it. */
  private tellMods(ch: ChannelLike): void {
    if (ch.readyState !== 'open') return
    if (typeof this.mods !== 'string') return ch.close()
    const bytes = new TextEncoder().encode(this.mods), length = new DataView(new ArrayBuffer(4))
    length.setUint32(0, bytes.length)
    ch.send(length)
    for (let at = 0; at < bytes.length; at += CHUNK_BYTES) ch.send(bytes.slice(at, at + CHUNK_BYTES))
  }

  start(): void {
    this.stopped = false
    this.open()
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.retry)
    clearInterval(this.ping)
    this.ws?.close(1000, 'stopped')
    this.ws = null
    for (const peer of [...this.peers.keys()]) this.drop(peer)
    this.setOnline(false)
  }

  private open(): void {
    const ws = this.o.socket(wsUrl(this.o.coordinatorUrl, `/v1/rooms/${this.o.code}/host?token=${encodeURIComponent(this.o.hostToken)}`))
    this.ws = ws
    ws.onopen = () => {
      this.backoff = 1000
      this.o.log.info('p2p host: coordinator connected', { code: this.o.code })
      this.setOnline(true)
      clearInterval(this.ping)
      this.ping = setInterval(() => {
        if (ws.readyState === 1) ws.send(PING)
      }, HOST_PING_MS)
    }
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || ev.data === 'pong') return
      try {
        this.handle(JSON.parse(ev.data) as ToHost)
      } catch (e) {
        this.o.log.warn('p2p host: bad coordinator message', { error: String(e) })
      }
    }
    ws.onclose = (ev) => {
      if (this.ws !== ws) return
      clearInterval(this.ping)
      this.ws = null
      this.setOnline(false)
      if (this.stopped) return
      if (ev.code === 4000 || ev.code === 4004) {
        this.o.log.warn('p2p host: coordinator closed the room connection', { code: ev.code, reason: ev.reason })
        return
      }
      this.o.log.warn('p2p host: coordinator connection lost, retrying', { code: ev.code, inMs: this.backoff })
      this.retry = setTimeout(() => this.open(), this.backoff)
      this.backoff = Math.min(this.backoff * 2, 30_000)
    }
    ws.onerror = () => undefined
  }

  private setOnline(online: boolean): void {
    this.online = online
    this.emit()
  }

  private emit(): void {
    this.o.onState({ online: this.online, peers: [...this.peers.values()].map((p) => ({ ...p.info })) })
  }

  private send(msg: FromHost): void {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg))
  }

  private handle(msg: ToHost): void {
    if (msg.t === 'join') return this.join(msg.peer, msg.nickname, msg.verified)
    if (msg.t === 'leave') {
      const state = this.peers.get(msg.peer)
      // A connected friend no longer needs the coordinator; only an unfinished handshake is abandoned.
      if (state && state.info.state !== 'connected') this.drop(msg.peer)
      return
    }
    if (msg.t === 'signal') void this.signal(msg.peer, msg.data)
  }

  private join(peer: string, nickname: string, verified: boolean): void {
    this.drop(peer)
    for (const [id, p] of this.peers) if (p.info.nickname.toLowerCase() === nickname.toLowerCase()) this.drop(id) // reconnect
    const pc = this.o.peer({ iceServers: [{ urls: [...STUN_SERVERS] }] })
    const local = new LocalCandidates({
      send: (candidate) => this.send({ t: 'signal', peer, data: { candidate } }),
      only: this.o.onlyCandidates,
    })
    const state: PeerState = {
      info: { peer, nickname, verified, state: 'connecting' }, pc, remoteSet: false, queued: [], local, remote: new RemoteCandidates(), vpn: null,
      channels: new Set(), timer: undefined,
    }
    this.peers.set(peer, state)
    this.o.log.info('p2p host: friend joining', { peer, nickname, verified })
    void this.o.diag?.env().then((env) => {
      state.vpn = env.vpn
      this.o.log.info('p2p host: network', { internet: env.internetInterface ?? 'unknown', vpn: env.vpn ?? 'no' })
    }).catch(() => undefined)
    pc.onicecandidate = (ev) => local.add(ev.candidate)
    pc.onconnectionstatechange = () => {
      if (this.peers.get(peer) !== state) return
      if (pc.connectionState === 'connected' && state.info.state !== 'connected') void this.connected(state)
      if (pc.connectionState === 'failed') this.failed(state, this.reason(state))
      if (pc.connectionState === 'closed' || (pc.connectionState === 'disconnected' && state.info.state === 'connected')) {
        this.o.log.info('p2p host: friend disconnected', { peer, nickname, state: pc.connectionState })
        if (pc.connectionState === 'closed') this.drop(peer)
      }
    }
    pc.ondatachannel = (ev) => this.channel(state, ev.channel)
    state.timer = setTimeout(() => {
      if (state.info.state === 'connecting') this.failed(state, `no connection after ${(this.o.connectTimeoutMs ?? 30_000) / 1000} s; ${this.reason(state)}`)
    }, this.o.connectTimeoutMs ?? 30_000)
    this.emit()
  }

  private async connected(state: PeerState): Promise<void> {
    clearTimeout(state.timer)
    state.info.state = 'connected'
    const path = await selectedPath(state.pc, this.o.diag?.interfaceOf).catch(() => null)
    if (path) state.info.path = path
    this.o.log.info('p2p host: friend connected directly', {
      nickname: state.info.nickname, path: path ? describePath(path) : 'unknown', iface: path?.iface ?? 'unknown', vpn: state.vpn ?? 'no',
      local: state.local.types.join(','), remote: state.remote.types.join(','),
    })
    this.emit()
  }

  private reason(state: PeerState): string {
    return iceFailureReason(state.local, state.remote, state.vpn)
  }

  private failed(state: PeerState, reason: string): void {
    clearTimeout(state.timer)
    if (state.info.state === 'failed') return
    state.info.state = 'failed'
    state.info.reason = reason
    this.o.log.warn('p2p host: direct connection failed', { nickname: state.info.nickname, reason })
    state.pc.close()
    this.emit()
  }

  private drop(peer: string): void {
    const state = this.peers.get(peer)
    if (!state) return
    clearTimeout(state.timer)
    this.peers.delete(peer)
    for (const ch of state.channels) ch.close()
    state.pc.close()
    this.emit()
  }

  private async signal(peer: string, data: SignalData): Promise<void> {
    const state = this.peers.get(peer)
    if (!state) return
    try {
      if ('sdp' in data) {
        if (data.sdp.type !== 'offer') return
        await state.pc.setRemoteDescription(data.sdp)
        state.remoteSet = true
        for (const q of state.queued.splice(0)) await this.addCandidate(state, q)
        const answer = await state.pc.createAnswer()
        await state.pc.setLocalDescription(answer)
        const local = state.pc.localDescription
        if (local) this.send({ t: 'signal', peer, data: { sdp: { type: 'answer', sdp: local.sdp } } })
      } else if (!state.remoteSet) {
        state.queued.push(data)
      } else {
        await this.addCandidate(state, data)
      }
    } catch (e) {
      this.failed(state, `signalling failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  private async addCandidate(state: PeerState, data: SignalData): Promise<void> {
    if (!('candidate' in data)) return
    if (data.candidate) state.remote.add(data.candidate.candidate)
    await state.pc.addIceCandidate(data.candidate).catch((e: unknown) => this.o.log.warn('p2p host: bad remote candidate', { error: String(e) }))
  }

  /** `ctl` proves the path; `mods` asks for the list of mods; every `mc` channel is one Minecraft TCP connection of the friend's game. */
  private channel(state: PeerState, ch: ChannelLike): void {
    ch.binaryType = 'arraybuffer'
    if (ch.label === 'ctl') return
    if ((ch.label !== 'mc' && ch.label !== 'mods') || state.channels.size >= (this.o.maxChannelsPerPeer ?? 8)) return ch.close()
    state.channels.add(ch)
    if (ch.label === 'mods') {
      ch.onclose = () => {
        state.channels.delete(ch)
        this.asking.delete(ch)
      }
      const answer = () => (this.mods === undefined ? void this.asking.add(ch) : this.tellMods(ch))
      if (ch.readyState === 'open') answer()
      else ch.onopen = answer
      return
    }
    const received: Uint8Array[] = []
    let total = 0
    let verdictReached = false
    const close = (reason: string) => {
      this.o.log.warn('p2p host: refused a game connection', { nickname: state.info.nickname, reason })
      state.channels.delete(ch)
      ch.close()
    }
    ch.onclose = () => state.channels.delete(ch)
    ch.onmessage = async (ev) => {
      const bytes = toBytes(ev.data)
      if (!bytes) return
      received.push(bytes)
      total += bytes.length
      if (verdictReached) return
      const all = new Uint8Array(total)
      let at = 0
      for (const b of received) {
        all.set(b, at)
        at += b.length
      }
      const verdict = inspectHandshake(all, this.o.mobPack)
      if (verdict.kind === 'more') return
      if (verdict.kind === 'invalid') return close(verdict.reason)
      if (verdict.kind === 'login' && verdict.name !== state.info.nickname) return close(`Login Start name ${verdict.name} is not the ticket's ${state.info.nickname}`)
      verdictReached = true
      if (verdict.kind === 'login') {
        const refusal = await this.o.refuse(this.hostNickname, verdict.name, state.info.verified).catch(() => 'operator' as const)
        if (refusal) {
          if (ch.readyState === 'open') ch.send(loginDisconnectPacket(REFUSED[refusal]))
          return close(`${verdict.name} is the nickname of the ${refusal}`)
        }
        // Gone while the list was being read, or the host has just taken this nickname.
        if (!state.channels.has(ch) || ch.readyState !== 'open' || this.hostNickname?.toLowerCase() === verdict.name.toLowerCase()) return close('the friend is gone')
      }
      if (verdict.kind === 'pack') received.splice(0, received.length, verdict.request)
      const pack = verdict.kind === 'pack'
      const socket = this.o.connect(this.o.serverPort)
      socket.once('connect', () => {
        pipe(socket, ch, { initial: received.splice(0, pack ? 1 : received.length), answerOnly: pack, onClose: () => state.channels.delete(ch) })
      })
      socket.once('error', (e) => {
        if (socket.connecting) close(`local server unreachable: ${e.message}`)
      })
    }
  }
}
