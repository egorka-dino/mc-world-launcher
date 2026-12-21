import { describe, expect, it } from 'vitest'
import { LocalCandidates } from '../../src/adapters/p2p/candidates'
import { iceFailureReason } from '../../src/adapters/p2p/diagnose'
import type { IceCandidateLike } from '../../src/adapters/p2p/rtc'

const host = (port: number): IceCandidateLike => ({ candidate: `candidate:1 1 udp 2122260223 192.168.1.23 ${port} typ host generation 0`, sdpMid: '0', sdpMLineIndex: 0, type: 'host' })
const srflx: IceCandidateLike = { candidate: 'candidate:2 1 udp 1686052607 198.51.100.4 40000 typ srflx raddr 192.168.1.23 rport 54400', sdpMid: '0', sdpMLineIndex: 0, type: 'srflx' }

describe('local candidates', () => {
  it('forwards candidates with their type and family; test builds keep one type', () => {
    const sent: (string | null)[] = []
    const local = new LocalCandidates({ send: (c) => sent.push(c ? c.candidate : null) })
    local.add(host(54400))
    local.add(srflx)
    local.add(null)
    expect(sent).toEqual([host(54400).candidate, srflx.candidate, null])
    expect(local.types).toEqual(['host', 'srflx'])
    expect(local.families).toEqual(['ipv4', 'ipv4'])
    const only: (string | null)[] = []
    const srflxOnly = new LocalCandidates({ send: (c) => only.push(c ? c.candidate : null), only: 'srflx' })
    srflxOnly.add(host(1))
    srflxOnly.add(srflx)
    expect(only).toEqual([srflx.candidate])
  })
})

describe('ICE failure reason', () => {
  it('names address families and a VPN on the internet route', () => {
    const r = iceFailureReason({ types: ['host', 'host', 'srflx'], families: ['ipv4', 'ipv4', 'ipv4'] }, { types: ['host', 'srflx'], families: ['ipv4', 'ipv4'] }, 'utun4')
    expect(r).toContain('both sides are behind NAT')
    expect(r).toContain('host×2, srflx×1 (ipv4×3)')
    expect(r).toContain('through utun4 (VPN)')
  })

  it('a side without a public address is named, with no VPN mention when there is none', () => {
    const r = iceFailureReason({ types: ['host'], families: ['ipv4'] }, { types: ['host', 'srflx'], families: ['ipv4', 'ipv6'] })
    expect(r).toContain('this computer got no public address')
    expect(r).toContain('remote candidates: host×1, srflx×1 (ipv4×1, ipv6×1)')
    expect(r).not.toContain('VPN')
  })
})
