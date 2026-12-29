import { createConnection, createServer } from 'node:net'
import { refuseNickname } from '@core/services/Operators'
import type { NetCommand, NetEvent } from '@shared/netWorker'
import { GuestAgent, P2pError } from './guestAgent'
export type { NetCommand, NetEvent } from '@shared/netWorker'
import { HostAgent } from './hostAgent'
import type { NetLog, PeerFactory, SocketFactory } from './rtc'
import type { NetDiagnostics } from './candidates'

/**
 * Runs inside the hidden network window (src/preload/netWorker.ts): Chromium's WebRTC and WebSocket plus Node's `net`, so
 * game bytes go from a TCP socket straight into a data channel in one process. Main only sends commands.
 */
export function createNetWorker(
  rtc: { peer: PeerFactory; socket: SocketFactory },
  emit: (e: NetEvent) => void,
  /** Routing diagnostics (Node; absent in tests): VPN on the internet route, adapter of the selected pair. */
  diag?: NetDiagnostics,
): (cmd: NetCommand) => void {
  const log: NetLog = {
    info: (msg, data) => emit({ t: 'log', level: 'info', msg, data }),
    warn: (msg, data) => emit({ t: 'log', level: 'warn', msg, data }),
  }
  let host: HostAgent | null = null, hostCode = ''
  const guests = new Map<string, GuestAgent>()

  return (cmd) => {
    if (cmd.t === 'host-start') {
      host?.stop()
      hostCode = cmd.code
      host = new HostAgent({
        coordinatorUrl: cmd.coordinatorUrl, code: cmd.code, hostToken: cmd.hostToken, serverPort: cmd.serverPort, mobPack: cmd.mobPack,
        peer: rtc.peer, socket: rtc.socket, log, onlyCandidates: cmd.onlyCandidates, diag,
        hostNickname: cmd.hostNickname, refuse: (host_, nickname, verified) => refuseNickname(cmd.serverDir, host_, nickname, verified),
        connect: (port) => createConnection({ host: '127.0.0.1', port }),
        onState: (s) => emit({ t: 'host-state', online: s.online, peers: s.peers }),
      })
      host.start()
    } else if (cmd.t === 'host-nickname') {
      host?.setHostNickname(cmd.nickname)
    } else if (cmd.t === 'host-mods') {
      if (hostCode === cmd.code) host?.setMods(cmd.mods)
    } else if (cmd.t === 'host-stop') {
      host?.stop()
      host = null
    } else if (cmd.t === 'guest-connect') {
      guests.get(cmd.code)?.close()
      const agent = new GuestAgent({
        coordinatorUrl: cmd.coordinatorUrl, code: cmd.code, ticket: cmd.ticket, peer: rtc.peer, socket: rtc.socket, log,
        onlyCandidates: cmd.onlyCandidates, diag,
        listen: (onConnection) => new Promise((resolve, reject) => {
          const server = createServer(onConnection)
          server.once('error', reject)
          server.listen(0, '127.0.0.1', () => resolve(server))
        }),
        onLost: (reason) => {
          if (guests.get(cmd.code) === agent) guests.delete(cmd.code)
          emit({ t: 'guest-lost', code: cmd.code, reason })
        },
      })
      guests.set(cmd.code, agent)
      agent.connect().then(
        ({ port, path }) => emit({ t: 'guest-connected', id: cmd.id, code: cmd.code, port, path }),
        (e: unknown) => {
          if (guests.get(cmd.code) === agent) guests.delete(cmd.code)
          emit({
            t: 'guest-failed', id: cmd.id, code: cmd.code, kind: e instanceof P2pError ? e.kind : 'ice', reason: e instanceof Error ? e.message : String(e),
            vpn: e instanceof P2pError ? e.vpn : null,
          })
        },
      )
    } else if (cmd.t === 'guest-mods') {
      const answer = (mods: string | null) => emit({ t: 'guest-mods', id: cmd.id, mods })
      const guest = guests.get(cmd.code)
      if (guest) guest.mods().then(answer, () => answer(null))
      else answer(null)
    } else if (cmd.t === 'guest-close') {
      guests.get(cmd.code)?.close()
      guests.delete(cmd.code)
    }
  }
}
