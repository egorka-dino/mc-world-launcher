import type { Socket } from 'node:net'
import type { ChannelLike } from './rtc'

/** SCTP messages stay small: every WebRTC implementation accepts 16 KiB. */
export const CHUNK_BYTES = 16 * 1024
/** Stop reading the TCP side while this much waits in the data channel... */
export const HIGH_WATER = 1024 * 1024
/** ...and resume when it has drained to this. */
export const LOW_WATER = 256 * 1024
/** A local Minecraft that stops reading: give up instead of buffering without limit. */
export const MAX_SOCKET_BACKLOG = 32 * 1024 * 1024

export interface PipeOptions {
  /** Bytes already received from the channel that must reach the socket first (the checked handshake on the host). */
  initial?: Uint8Array[]
  /** Nothing more from the channel reaches the socket: only its answer goes back. */
  answerOnly?: boolean
  highWater?: number
  lowWater?: number
  maxSocketBacklog?: number
  onClose?(reason: string): void
}

export function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return null
}

/**
 * Join a TCP socket and an open, reliable, ordered data channel in both directions with backpressure: socket → channel pauses
 * the socket while the channel's send buffer is above the high-water mark; channel → socket has no pause in WebRTC, so a socket
 * that stops draining is closed once its backlog passes the limit. Either side closing closes the other.
 */
export function pipe(socket: Socket, channel: ChannelLike, opts: PipeOptions = {}): () => void {
  const high = opts.highWater ?? HIGH_WATER
  const low = opts.lowWater ?? LOW_WATER
  const maxBacklog = opts.maxSocketBacklog ?? MAX_SOCKET_BACKLOG
  let done = false
  channel.binaryType = 'arraybuffer'
  channel.bufferedAmountLowThreshold = low

  const finish = (reason: string): void => {
    if (done) return
    done = true
    socket.off('data', onData)
    channel.onmessage = null
    channel.onbufferedamountlow = null
    channel.onclose = null
    channel.onerror = null
    // end() lets queued bytes reach the game first; destroy() follows if it never drains.
    if (!socket.destroyed) {
      socket.end()
      setTimeout(() => socket.destroy(), 5000).unref?.()
    }
    if (channel.readyState === 'open' || channel.readyState === 'connecting') {
      try {
        channel.close()
      } catch {
        // already closing
      }
    }
    opts.onClose?.(reason)
  }

  const onData = (chunk: Buffer): void => {
    try {
      for (let i = 0; i < chunk.length; i += CHUNK_BYTES) channel.send(chunk.subarray(i, i + CHUNK_BYTES))
    } catch (e) {
      return finish(`channel send failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (channel.bufferedAmount > high) socket.pause()
  }

  channel.onbufferedamountlow = () => {
    if (!done && socket.isPaused()) socket.resume()
  }
  channel.onmessage = (ev) => {
    const bytes = toBytes(ev.data)
    if (!bytes || done || opts.answerOnly) return
    socket.write(bytes)
    if (socket.writableLength > maxBacklog) finish('local game is not reading')
  }
  channel.onclose = () => finish('channel closed')
  channel.onerror = () => finish('channel error')
  socket.on('data', onData)
  socket.on('end', () => finish('socket ended'))
  socket.on('close', () => finish('socket closed'))
  socket.on('error', (e) => finish(`socket error: ${e.message}`))

  for (const bytes of opts.initial ?? []) socket.write(bytes)
  if (socket.isPaused()) socket.resume()
  return () => finish('closed')
}
