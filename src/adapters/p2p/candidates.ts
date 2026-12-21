import { candidateFamily, candidateType } from './rtc'
import type { IceCandidateLike } from './rtc'

/** What the routing table says, for diagnostics only (src/adapters/p2p/netEnv.ts). */
export interface NetDiagnostics {
  env(): Promise<{ internetInterface: string | null; vpn: string | null }>
  /** Interface name of a local address (which adapter the selected candidate pair uses). */
  interfaceOf(address: string): string | null
}

/**
 * The local side of trickle ICE for one peer connection: forwards candidates and keeps the counts the failure reason is built
 * from. `only` (test builds) keeps one candidate type, to force and measure the STUN path on one machine.
 */
export class LocalCandidates {
  readonly types: string[] = []
  readonly families: string[] = []

  constructor(private readonly o: { send(c: IceCandidateLike | null): void; only?: string | undefined }) {}

  add(c: IceCandidateLike | null): void {
    if (!c) return this.o.send(null)
    if (!c.candidate) return
    const type = c.type ?? candidateType(c.candidate)
    if (this.o.only && type !== this.o.only) return
    this.types.push(type)
    this.families.push(candidateFamily(c.candidate))
    this.o.send({ candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex })
  }
}

/** The other side's candidates as they arrive, for the failure reason. */
export class RemoteCandidates {
  readonly types: string[] = []
  readonly families: string[] = []

  add(line: string): void {
    this.types.push(candidateType(line))
    this.families.push(candidateFamily(line))
  }
}
