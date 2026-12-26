/**
 * Just enough of the Minecraft Java protocol to check who is connecting before a friend's bytes reach the server: the Handshake
 * packet and, for a login, the Login Start packet with the player's name. Both come before compression and encryption, in every
 * version the launcher supports. Nothing after them is parsed.
 */

export type HandshakeVerdict =
  | { kind: 'more' }
  | { kind: 'status' }
  | { kind: 'login'; name: string }
  /** The game asks for the resource pack with mobs; `request` is written anew here, nothing of the friend's text goes further. */
  | { kind: 'pack'; request: Uint8Array }
  | { kind: 'invalid'; reason: string }

/** More than this before the verdict is not a real client. */
export const MAX_PREFIX_BYTES = 2048

function readVarInt(buf: Uint8Array, offset: number): { value: number; next: number } | null | 'bad' {
  let value = 0
  for (let i = 0; i < 5; i++) {
    if (offset + i >= buf.length) return null
    const byte = buf[offset + i]!
    value |= (byte & 0x7f) << (7 * i)
    if ((byte & 0x80) === 0) return { value, next: offset + i + 1 }
  }
  return 'bad'
}

/** One length-prefixed packet at `offset`: its id and body, or null when it has not fully arrived. */
function readPacket(buf: Uint8Array, offset: number): { id: number; body: Uint8Array; next: number } | null | 'bad' {
  const len = readVarInt(buf, offset)
  if (len === null || len === 'bad') return len
  if (len.value <= 0 || len.value > MAX_PREFIX_BYTES) return 'bad'
  if (len.next + len.value > buf.length) return null
  const packet = buf.subarray(len.next, len.next + len.value)
  const id = readVarInt(packet, 0)
  if (id === null || id === 'bad') return 'bad'
  return { id: id.value, body: packet.subarray(id.next), next: len.next + len.value }
}

function readString(buf: Uint8Array, offset: number, maxChars: number): { value: string; next: number } | 'bad' {
  const len = readVarInt(buf, offset)
  if (len === null || len === 'bad' || len.value < 0 || len.value > maxChars * 4 || len.next + len.value > buf.length) return 'bad'
  return { value: new TextDecoder().decode(buf.subarray(len.next, len.next + len.value)), next: len.next + len.value }
}

/** MCW Mob Pack gives the pack from the game port and reads no more than this. */
const MAX_REQUEST_BYTES = 4096
const PACK_REQUEST = /^GET (\/mcw\/[0-9a-f]{40}\.zip) HTTP\/1\.1\r\n/

/** The only HTTP request that may reach a server: the pack of its mobs. */
function inspectPackRequest(buf: Uint8Array): HandshakeVerdict {
  const text = new TextDecoder('latin1').decode(buf.subarray(0, MAX_REQUEST_BYTES))
  const end = text.indexOf('\r\n\r\n')
  if (end < 0) return buf.length >= MAX_REQUEST_BYTES ? { kind: 'invalid', reason: 'too long a request' } : { kind: 'more' }
  const path = PACK_REQUEST.exec(text)?.[1]
  if (!path) return { kind: 'invalid', reason: 'not a request for the pack' }
  return { kind: 'pack', request: new TextEncoder().encode(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`) }
}

/** Inspect everything a connection has sent so far (call again with the grown buffer while the verdict is `more`). */
export function inspectHandshake(buf: Uint8Array, mobPack = false): HandshakeVerdict {
  // «GET » cannot begin a game connection the gate would let through: 0x47 is a length and 0x45 is not the handshake.
  if (mobPack && buf.length > 0 && buf.length < 4 && [...buf].every((b, i) => b === 'GET '.charCodeAt(i))) return { kind: 'more' }
  if (mobPack && buf[0] === 0x47 && buf[1] === 0x45 && buf[2] === 0x54 && buf[3] === 0x20) return inspectPackRequest(buf)
  if (buf.length > 0 && buf[0] === 0xfe) return { kind: 'invalid', reason: 'legacy ping' }
  const hs = readPacket(buf, 0)
  if (hs === 'bad') return { kind: 'invalid', reason: 'malformed handshake' }
  if (hs === null) return buf.length > MAX_PREFIX_BYTES ? { kind: 'invalid', reason: 'too long' } : { kind: 'more' }
  if (hs.id !== 0x00) return { kind: 'invalid', reason: `unexpected packet ${hs.id}` }
  const protocol = readVarInt(hs.body, 0)
  if (protocol === null || protocol === 'bad') return { kind: 'invalid', reason: 'malformed handshake' }
  const address = readString(hs.body, protocol.next, 255)
  if (address === 'bad' || address.next + 2 > hs.body.length) return { kind: 'invalid', reason: 'malformed handshake' }
  const next = readVarInt(hs.body, address.next + 2)
  if (next === null || next === 'bad') return { kind: 'invalid', reason: 'malformed handshake' }
  if (next.value === 1) return { kind: 'status' }
  if (next.value !== 2 && next.value !== 3) return { kind: 'invalid', reason: `next state ${next.value}` }
  const login = readPacket(buf, hs.next)
  if (login === 'bad') return { kind: 'invalid', reason: 'malformed login' }
  if (login === null) return buf.length > MAX_PREFIX_BYTES ? { kind: 'invalid', reason: 'too long' } : { kind: 'more' }
  if (login.id !== 0x00) return { kind: 'invalid', reason: `unexpected login packet ${login.id}` }
  const name = readString(login.body, 0, 16)
  if (name === 'bad') return { kind: 'invalid', reason: 'malformed login' }
  return { kind: 'login', name: name.value }
}

// --- encoding (the refusal of the gate, tests and the scripted end-to-end client) ---------------------------------------------------------------

export function varInt(value: number): number[] {
  const out: number[] = []
  let v = value >>> 0
  do {
    let byte = v & 0x7f
    v >>>= 7
    if (v !== 0) byte |= 0x80
    out.push(byte)
  } while (v !== 0)
  return out
}

const str = (s: string): number[] => {
  const bytes = [...new TextEncoder().encode(s)]
  return [...varInt(bytes.length), ...bytes]
}

export function packet(id: number, body: number[]): Uint8Array {
  const inner = [...varInt(id), ...body]
  return Uint8Array.from([...varInt(inner.length), ...inner])
}

export function handshakePacket(protocol: number, host: string, port: number, nextState: 1 | 2 | 3): Uint8Array {
  return packet(0x00, [...varInt(protocol), ...str(host), (port >> 8) & 0xff, port & 0xff, ...varInt(nextState)])
}

/** Says to the game why it may not come in: the login disconnect, whose text is JSON in every version. */
export const loginDisconnectPacket = (text: string): Uint8Array => packet(0x00, str(JSON.stringify({ text })))

/** Login Start as sent since 1.20.2: name + UUID. */
export function loginStartPacket(name: string, uuid = new Uint8Array(16)): Uint8Array {
  return packet(0x00, [...str(name), ...uuid])
}
