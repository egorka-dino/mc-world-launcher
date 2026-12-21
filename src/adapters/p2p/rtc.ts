/**
 * The slice of the W3C WebRTC and WebSocket APIs the friends networking uses. In the launcher they are Chromium's own
 * implementations (the hidden network window, src/preload/netWorker.ts); unit tests pass fakes.
 */

export interface ChannelLike {
  readonly label: string
  readonly readyState: 'connecting' | 'open' | 'closing' | 'closed'
  binaryType: string
  readonly bufferedAmount: number
  bufferedAmountLowThreshold: number
  send(data: ArrayBuffer | ArrayBufferView | string): void
  close(): void
  onopen: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
  onerror: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onbufferedamountlow: ((ev: unknown) => void) | null
}

export interface IceCandidateLike {
  candidate: string
  sdpMid: string | null
  sdpMLineIndex: number | null
  /** host | srflx | prflx | relay (Chromium fills it in). */
  type?: string | null
}

export interface StatsReportLike {
  forEach(cb: (value: Record<string, unknown>) => void): void
}

export interface PeerLike {
  readonly connectionState: string
  readonly iceConnectionState: string
  readonly iceGatheringState: string
  onicecandidate: ((ev: { candidate: IceCandidateLike | null }) => void) | null
  ondatachannel: ((ev: { channel: ChannelLike }) => void) | null
  onconnectionstatechange: ((ev: unknown) => void) | null
  oniceconnectionstatechange: ((ev: unknown) => void) | null
  createDataChannel(label: string, init?: { ordered?: boolean }): ChannelLike
  createOffer(): Promise<{ type: string; sdp?: string }>
  createAnswer(): Promise<{ type: string; sdp?: string }>
  setLocalDescription(desc: { type: string; sdp?: string }): Promise<void>
  setRemoteDescription(desc: { type: 'offer' | 'answer'; sdp: string }): Promise<void>
  addIceCandidate(candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } | null): Promise<void>
  readonly localDescription: { type: string; sdp: string } | null
  getStats(): Promise<StatsReportLike>
  close(): void
}

export type PeerFactory = (config: { iceServers: { urls: string[] }[] }) => PeerLike

export interface SocketLike {
  readonly readyState: number
  send(text: string): void
  close(code?: number, reason?: string): void
  onopen: ((ev: unknown) => void) | null
  onclose: ((ev: { code?: number; reason?: string }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
}

export type SocketFactory = (url: string) => SocketLike

export interface NetLog {
  info(msg: string, data?: object): void
  warn(msg: string, data?: object): void
}

/** Candidate type from an SDP candidate line (`... typ srflx ...`). */
export function candidateType(line: string): string {
  return /\btyp (\w+)/.exec(line)?.[1] ?? 'unknown'
}

/** Address family of a candidate line: `.local` mDNS names are hidden host addresses. */
export function candidateFamily(line: string): 'ipv4' | 'ipv6' | 'mdns' | 'unknown' {
  const addr = line.split(' ')[4] ?? ''
  if (addr.endsWith('.local')) return 'mdns'
  if (addr.includes(':')) return 'ipv6'
  if (/^\d+\.\d+\.\d+\.\d+$/.test(addr)) return 'ipv4'
  return 'unknown'
}

export const countBy = (items: string[]): string =>
  Object.entries(items.reduce<Record<string, number>>((acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }), {}))
    .map(([k, n]) => `${k}×${n}`)
    .join(', ') || 'none'
