import { describe, expect, it } from 'vitest'
import { MAX_PREFIX_BYTES, handshakePacket, inspectHandshake, loginStartPacket, packet } from '../../src/adapters/p2p/mcHandshake'

const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]))

describe('Minecraft handshake gate', () => {
  it('lets a status ping through', () => {
    expect(inspectHandshake(handshakePacket(775, '127.0.0.1', 51234, 1))).toEqual({ kind: 'status' })
  })

  it('reads the Login Start name, also when the packets arrive in pieces', () => {
    const all = join(handshakePacket(775, 'localhost', 25565, 2), loginStartPacket('Alex_99'))
    for (let cut = 1; cut < all.length; cut++) expect(inspectHandshake(all.subarray(0, cut))).toEqual({ kind: 'more' })
    expect(inspectHandshake(all)).toEqual({ kind: 'login', name: 'Alex_99' })
    // transfer (next state 3) is a login too
    expect(inspectHandshake(join(handshakePacket(775, 'x', 1, 3), loginStartPacket('Steve')))).toEqual({ kind: 'login', name: 'Steve' })
  })

  it('refuses anything that is not a modern client', () => {
    expect(inspectHandshake(Uint8Array.from([0xfe, 0x01]))).toMatchObject({ kind: 'invalid', reason: 'legacy ping' })
    expect(inspectHandshake(packet(0x05, [1, 2, 3]))).toMatchObject({ kind: 'invalid' })
    expect(inspectHandshake(Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0x01]))).toMatchObject({ kind: 'invalid' })
    expect(inspectHandshake(join(handshakePacket(775, 'x', 1, 2), packet(0x01, [0])))).toMatchObject({ kind: 'invalid' })
    // a length prefix that promises more than the gate will ever buffer
    expect(inspectHandshake(Uint8Array.from([0xff, 0x7f]))).toMatchObject({ kind: 'invalid' })
    expect(inspectHandshake(new Uint8Array(MAX_PREFIX_BYTES + 10).fill(0x80))).toMatchObject({ kind: 'invalid' })
  })
})
