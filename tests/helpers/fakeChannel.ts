import type { ChannelLike } from '../../src/adapters/p2p/rtc'

/**
 * An in-memory reliable, ordered data channel pair with a simulated send buffer: `bufferedAmount` grows on send and drains
 * by `drainBytes` every `drainMs`, so backpressure can be observed. `paused` stops delivery entirely.
 */
export class FakeChannel implements ChannelLike {
  readyState: ChannelLike['readyState'] = 'open'
  binaryType = 'arraybuffer'
  bufferedAmount = 0
  bufferedAmountLowThreshold = 0
  onopen: ChannelLike['onopen'] = null
  onclose: ChannelLike['onclose'] = null
  onerror: ChannelLike['onerror'] = null
  onmessage: ChannelLike['onmessage'] = null
  onbufferedamountlow: ChannelLike['onbufferedamountlow'] = null
  peer: FakeChannel | null = null
  paused = false
  maxBuffered = 0
  private queue: Uint8Array[] = []
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(readonly label: string, private readonly drainBytes = 256 * 1024, drainMs = 1) {
    this.timer = setInterval(() => this.drain(), drainMs)
  }

  static pair(label = 'mc', drainBytes?: number): [FakeChannel, FakeChannel] {
    const a = new FakeChannel(label, drainBytes)
    const b = new FakeChannel(label, drainBytes)
    a.peer = b
    b.peer = a
    return [a, b]
  }

  send(data: ArrayBuffer | ArrayBufferView | string): void {
    if (this.readyState !== 'open') throw new Error('not open')
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    this.queue.push(new Uint8Array(bytes))
    this.bufferedAmount += bytes.length
    this.maxBuffered = Math.max(this.maxBuffered, this.bufferedAmount)
  }

  private drain(): void {
    if (this.paused || this.readyState === 'closed') return
    let budget = this.drainBytes
    const before = this.bufferedAmount
    while (budget > 0 && this.queue.length > 0) {
      const next = this.queue.shift()!
      budget -= next.length
      this.bufferedAmount -= next.length
      const ab = next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength)
      this.peer?.onmessage?.({ data: ab })
    }
    if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.onbufferedamountlow?.({})
    if (this.readyState === 'closing' && this.queue.length === 0) this.finishClose()
  }

  close(): void {
    if (this.readyState === 'closed' || this.readyState === 'closing') return
    this.readyState = 'closing'
    if (this.queue.length === 0) this.finishClose()
  }

  private finishClose(): void {
    this.readyState = 'closed'
    clearInterval(this.timer)
    this.onclose?.({})
    const p = this.peer
    if (p && p.readyState !== 'closed') {
      p.readyState = 'closed'
      clearInterval(p.timer)
      p.onclose?.({})
    }
  }
}
