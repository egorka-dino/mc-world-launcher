import { ipcRenderer } from 'electron'
import { createNetWorker } from '@adapters/p2p/worker'
import type { NetCommand, NetEvent } from '@adapters/p2p/worker'
import type { PeerFactory, SocketFactory } from '@adapters/p2p/rtc'
import { interfaceName, readNetEnv } from '@adapters/p2p/nodeNet'

/**
 * Preload of the hidden network window (src/main/friends/netWindow.ts). The window shows nothing and loads no remote content;
 * it exists only for Chromium's WebRTC stack. Commands come from main, events go back to main.
 */
const g = globalThis as unknown as { RTCPeerConnection: new (c: unknown) => unknown; WebSocket: new (url: string) => unknown }
const rtc = {
  peer: ((config) => new g.RTCPeerConnection(config)) as PeerFactory,
  socket: ((url) => new g.WebSocket(url)) as SocketFactory,
}
const run = createNetWorker(rtc, (event: NetEvent) => ipcRenderer.send('net:event', event), { env: () => readNetEnv(), interfaceOf: interfaceName })
ipcRenderer.on('net:command', (_event, cmd: NetCommand) => run(cmd))
ipcRenderer.send('net:event', { t: 'ready' } satisfies NetEvent)
