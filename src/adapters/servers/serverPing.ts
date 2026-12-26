import { promises as dns } from 'node:dns'
import { connect } from 'node:net'
import { z } from 'zod'
import { DEFAULT_MINECRAFT_PORT, HOST, splitAddress } from '@shared/servers'
import type { JoinTarget } from '@shared/servers'
import type { ServerPing } from '@core/ports'
import { handshakePacket, packet } from '../p2p/mcHandshake'

/** For everything together: DNS, connecting and the reply, however slowly it trickles in. */
export const PING_TIMEOUT_MS = 5000
const SRV_TIMEOUT_MS = 2000
/** The game allows 32767 characters, a 64 × 64 icon included. */
export const MAX_STATUS_BYTES = 128 * 1024
const MAX_ICON_BYTES = 48 * 1024
const PNG_START = 'data:image/png;base64,'

export type SrvLookup = (name: string) => Promise<{ name: string; port: number; priority: number; weight: number }[]>

const resolver = new dns.Resolver({ timeout: SRV_TIMEOUT_MS, tries: 1 })
const lookupSrv: SrvLookup = (name) => resolver.resolveSrv(name)

/**
 * Where the game really connects: `_minecraft._tcp.<host>`, asked only for the default port, as the game does. The answer comes from
 * the network, so its host passes the same rule as a typed one. No record, or no answer: the address itself.
 */
export async function resolveServer(address: string, srv: SrvLookup = lookupSrv): Promise<JoinTarget> {
  const typed = splitAddress(address)
  if (typed.port !== DEFAULT_MINECRAFT_PORT || /^[\d.]+$/.test(typed.host)) return typed
  const records = await srv(`_minecraft._tcp.${typed.host}`).catch(() => [])
  const [best] = records
    .map((r) => ({ ...r, name: r.name.toLowerCase().replace(/\.$/, '') }))
    .filter((r) => HOST.test(r.name) && Number.isInteger(r.port) && r.port >= 1 && r.port <= 65535)
    .sort((a, b) => a.priority - b.priority || b.weight - a.weight)
  return best ? { host: best.name, port: best.port } : typed
}

const count = z.int().min(0).max(100_000_000)
/** Only what the launcher shows; one odd field does not hide the rest. */
const statusSchema = z.object({
  version: z.object({ name: z.string().catch(''), protocol: z.int().catch(-1) }).catch({ name: '', protocol: -1 }),
  players: z.object({ online: count, max: count }).nullable().catch(null),
  favicon: z.string().nullable().catch(null),
  enforcesSecureChat: z.boolean().catch(false),
})

/** A square 64 × 64 PNG, or null. The data goes into an <img>, never into markup. */
export function checkIcon(icon: string | null): string | null {
  if (!icon?.startsWith(PNG_START)) return null
  const base64 = icon.slice(PNG_START.length).replace(/[\r\n]/g, '')
  if (base64.length > (MAX_ICON_BYTES * 4) / 3 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null
  const head = Buffer.from(base64.slice(0, 64), 'base64')
  if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47 || head.toString('latin1', 12, 16) !== 'IHDR') return null
  return head.readUInt32BE(16) === 64 && head.readUInt32BE(20) === 64 ? PNG_START + base64 : null
}

export function parseStatus(json: string): Omit<ServerPing, 'target'> {
  const raw: unknown = JSON.parse(json)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('the status is not an object')
  const s = statusSchema.parse(raw)
  return {
    protocol: s.version.protocol,
    versionName: s.version.name.slice(0, 200),
    players: s.players,
    icon: checkIcon(s.favicon),
    checksLicense: s.enforcesSecureChat,
  }
}

function varInt(buf: Buffer, offset: number): { value: number; next: number } | null {
  let value = 0
  for (let i = 0; i < 5; i++) {
    const byte = buf[offset + i]
    if (byte === undefined) return null
    value |= (byte & 0x7f) << (7 * i)
    if ((byte & 0x80) === 0) return { value, next: offset + i + 1 }
  }
  throw new Error('malformed length')
}

/** The JSON of the status packet, or null while it has not fully arrived. Throws on anything else. */
export function readStatus(buf: Buffer): string | null {
  const length = varInt(buf, 0)
  if (!length) return null
  if (length.value < 3 || length.value > MAX_STATUS_BYTES) throw new Error('unreasonable packet length')
  const end = length.next + length.value
  if (buf.length < end) return null
  const body = buf.subarray(0, end)
  const id = varInt(body, length.next)
  const text = id && varInt(body, id.next)
  if (id?.value !== 0 || !text || text.value < 0 || text.next + text.value > end) throw new Error('not a status reply')
  return body.toString('utf8', text.next, text.next + text.value)
}

export interface PingOptions {
  /** The protocol to ask with; -1 when unknown. */
  protocol: number
  timeoutMs?: number | undefined
  srv?: SrvLookup | undefined
}

/** Server List Ping, what the game's Multiplayer screen does. No login, no nickname. Rejects when there is no usable answer in time. */
export async function pingServer(address: string, { protocol, timeoutMs = PING_TIMEOUT_MS, srv }: PingOptions): Promise<ServerPing> {
  const deadline = Date.now() + timeoutMs
  const target = await resolveServer(address, srv)
  const json = await new Promise<string>((resolve, reject) => {
    const socket = connect({ host: target.host, port: target.port })
    const finish = (done: () => void): void => {
      clearTimeout(timer)
      socket.destroy()
      done()
    }
    const timer = setTimeout(() => finish(() => reject(new Error('the server did not answer in time'))), Math.max(1, deadline - Date.now()))
    const chunks: Buffer[] = []
    let size = 0
    socket.on('connect', () => {
      // The typed host: a proxy for several servers chooses by it.
      socket.write(Buffer.concat([handshakePacket(protocol, splitAddress(address).host, target.port, 1), packet(0x00, [])]))
    })
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      size += chunk.length
      try {
        if (size > MAX_STATUS_BYTES + 16) throw new Error('the reply is too large')
        const text = readStatus(Buffer.concat(chunks))
        if (text !== null) finish(() => resolve(text))
      } catch (e) {
        finish(() => reject(e as Error))
      }
    })
    socket.on('error', (e) => finish(() => reject(e)))
    socket.on('close', () => finish(() => reject(new Error('the server closed the connection'))))
  })
  return { ...parseStatus(json), target }
}
