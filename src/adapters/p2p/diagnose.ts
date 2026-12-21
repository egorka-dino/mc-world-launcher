import type { PathInfo } from '@shared/friends'
import { countBy } from './rtc'
import type { PeerLike } from './rtc'

/** The selected candidate pair of a connected peer connection, from `getStats()`. Addresses are read but never returned. */
export async function selectedPath(pc: PeerLike): Promise<PathInfo | null> {
  const report = await pc.getStats()
  const byId = new Map<string, Record<string, unknown>>()
  let pairId: string | undefined
  report.forEach((s) => {
    byId.set(String(s['id']), s)
    if (s['type'] === 'transport' && typeof s['selectedCandidatePairId'] === 'string') pairId = s['selectedCandidatePairId']
  })
  let pair = pairId ? byId.get(pairId) : undefined
  if (!pair) {
    report.forEach((s) => {
      if (!pair && s['type'] === 'candidate-pair' && s['state'] === 'succeeded' && (s['nominated'] || s['selected'])) pair = s
    })
  }
  if (!pair) return null
  const local = byId.get(String(pair['localCandidateId']))
  const remote = byId.get(String(pair['remoteCandidateId']))
  if (!local || !remote) return null
  const address = String(local['address'] ?? local['ip'] ?? '')
  const rtt = typeof pair['currentRoundTripTime'] === 'number' ? Math.round(pair['currentRoundTripTime'] * 1000) : null
  return {
    local: String(local['candidateType'] ?? 'unknown'),
    remote: String(remote['candidateType'] ?? 'unknown'),
    protocol: String(local['protocol'] ?? 'unknown'),
    ipv6: address.includes(':'),
    rttMs: rtt,
  }
}

/**
 * Why ICE found no direct path, from the candidate types each side offered. Without a TURN relay these are the cases that
 * fail: one side gathered no public (srflx) address because UDP is blocked, or both are behind NATs that refuse hole punching.
 */
export function iceFailureReason(localTypes: string[], remoteTypes: string[]): string {
  const counts = `local candidates: ${countBy(localTypes)}; remote candidates: ${countBy(remoteTypes)}`
  if (remoteTypes.length === 0) return `no candidates from the other side (its network may block UDP or the signalling stopped); ${counts}`
  if (!localTypes.includes('srflx')) return `this computer got no public address from STUN (UDP may be blocked here); ${counts}`
  if (!remoteTypes.includes('srflx') && !remoteTypes.includes('prflx')) return `the other side got no public address from STUN (UDP may be blocked there); ${counts}`
  return `both sides are behind NAT and hole punching failed (strict or symmetric NAT, a relay would be needed); ${counts}`
}
