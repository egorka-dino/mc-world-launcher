// A tiny Minecraft 26.3 player for end-to-end checks: joins an offline-mode server, stays in the world, confirms teleports and
// downloads the resource packs the server offers, as the real game does. Not a part of the launcher.
//
//   node scripts/mc-bot.mjs <host> <port> <nickname>
import { createHash, randomBytes } from 'node:crypto'
import { createConnection } from 'node:net'
import { pathToFileURL } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'

const PROTOCOL = 777
// Packet numbers of 26.3, from the server's own report (`net.minecraft.data.Main --reports`, packets.json).
const IN = {
  login: { 0: 'disconnect', 2: 'finished', 3: 'compression' },
  configuration: { 2: 'disconnect', 3: 'finish', 4: 'keepAlive', 5: 'ping', 9: 'pack', 15: 'knownPacks' },
  play: { 0x01: 'entity', 0x0b: 'chunksDone', 0x14: 'slot', 0x20: 'disconnect', 0x2d: 'keepAlive', 0x32: 'joined', 0x49: 'position', 0x52: 'pack', 0x78: 'reconfigure', 0x7c: 'chat' },
}
const varInt = (v) => { const out = []; v >>>= 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b) } while (v); return Buffer.from(out) }
const text = (s) => Buffer.concat([varInt(Buffer.byteLength(s)), Buffer.from(s)])
const readVar = (buf, at) => { let v = 0; for (let i = 0; i < 5; i++) { if (at + i >= buf.length) return null; const b = buf[at + i]; v |= (b & 0x7f) << (7 * i); if (!(b & 0x80)) return [v, at + i + 1] } return null }
const readText = (buf, at) => { const [length, from] = readVar(buf, at); return [buf.toString('utf8', from, from + length), from + length] }

/** Resolves when the player is in the world. `events` collects everything interesting; `packs` — the downloaded packs. */
export function join({ host = '127.0.0.1', port, name, address = host, timeoutMs = 60_000 }) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port })
    let state = 'login', buffer = Buffer.alloc(0), threshold = -1
    const player = { name, events: [], packs: [], entities: 0, closed: false, leave: () => socket.end() }
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(`${name}: did not join in time`)) }, timeoutMs)
    const send = (id, ...parts) => {
      const body = Buffer.concat([varInt(id), ...parts])
      const inner = threshold < 0 ? body : body.length >= threshold ? Buffer.concat([varInt(body.length), deflateSync(body)]) : Buffer.concat([varInt(0), body])
      if (!socket.destroyed) socket.write(Buffer.concat([varInt(inner.length), inner]))
    }
    const pack = async (body, reply) => {
      const id = body.subarray(0, 16)
      const [url, next] = readText(body, 16)
      const [hash] = readText(body, next)
      send(reply, id, varInt(3))
      try {
        const answer = await fetch(url)
        const bytes = Buffer.from(await answer.arrayBuffer())
        const sha1 = createHash('sha1').update(bytes).digest('hex')
        const ok = answer.ok && (!hash || sha1 === hash)
        player.packs.push({ url, size: bytes.length, ok })
        send(reply, id, varInt(4)); send(reply, id, varInt(ok ? 0 : 2))
      } catch (error) {
        player.packs.push({ url, size: 0, ok: false, error: String(error?.cause?.code ?? error) })
        send(reply, id, varInt(2))
      }
    }
    const handle = (kind, body) => {
      const config = state === 'configuration'
      if (kind === 'disconnect') { player.events.push(`disconnect ${body.toString('utf8').replace(/[^\x20-\x7e]/g, ' ')}`); socket.end() }
      else if (kind === 'compression') threshold = readVar(body, 0)[0]
      else if (kind === 'finished') {
        send(3); state = 'configuration'
        send(0, text('ru_ru'), Buffer.from([4]), varInt(0), Buffer.from([1, 0x7f]), varInt(1), Buffer.from([0, 1]), varInt(0))
      }
      else if (kind === 'knownPacks') send(7, body)
      else if (kind === 'ping') send(5, body)
      else if (kind === 'finish') { send(3); state = 'play' }
      else if (kind === 'keepAlive') send(config ? 4 : 0x1c, body)
      else if (kind === 'pack') void pack(Buffer.from(body), config ? 6 : 0x32)
      else if (kind === 'reconfigure') { send(0x10); state = 'configuration' }
      else if (kind === 'joined') { clearTimeout(timer); send(0x2c); resolve(player) }
      else if (kind === 'position') {
        // Position, then the speed (24 bytes), then where the player looks; the answer repeats the first and the last.
        const [id, at] = readVar(body, 0)
        send(0, varInt(id), body.subarray(at, at + 24), body.subarray(at + 48, at + 56))
      }
      else if (kind === 'chunksDone') { const rate = Buffer.alloc(4); rate.writeFloatBE(20); send(0x0b, rate) }
      else if (kind === 'entity') player.entities++
      else if (kind === 'slot') player.events.push('slot')
      else if (kind === 'chat') player.events.push(`chat ${body.toString('utf8').replace(/\p{Cc}/gu, ' ')}`)
    }
    socket.on('connect', () => {
      const shown = Buffer.alloc(2); shown.writeUInt16BE(port)
      send(0, varInt(PROTOCOL), text(address), shown, varInt(2))
      send(0, text(name), randomBytes(16))
    })
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        const size = readVar(buffer, 0)
        if (!size || buffer.length < size[1] + size[0]) return
        let body = buffer.subarray(size[1], size[1] + size[0])
        buffer = buffer.subarray(size[1] + size[0])
        if (threshold >= 0) { const [full, from] = readVar(body, 0); body = full ? inflateSync(body.subarray(from)) : body.subarray(from) }
        const [id, from] = readVar(body, 0)
        const kind = IN[state][id]
        if (kind) handle(kind, body.subarray(from))
      }
    })
    socket.on('error', (error) => { clearTimeout(timer); reject(error) })
    socket.on('close', () => { player.closed = true; clearTimeout(timer); reject(new Error(`${name}: ${player.events.at(-1) ?? 'closed'}`)) })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [host, port, name] = process.argv.slice(2)
  const player = await join({ host, port: Number(port), name })
  console.log(`${name} is in the world; Ctrl+C leaves`)
  setInterval(() => { for (const line of player.events.splice(0)) if (line !== 'slot') console.log(line); if (player.closed) process.exit(0) }, 500)
}
