import { createHash } from 'node:crypto'

/**
 * Offline player UUID exactly as vanilla derives it: UUID v3 (MD5) of the UTF-8 bytes `OfflinePlayer:<name>`
 * (version nibble 3, RFC 4122 variant). Case matters: `Steve` and `steve` are different players.
 */
export function offlineUuid(name: string): string {
  const h = createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest()
  h[6] = (h[6]! & 0x0f) | 0x30
  h[8] = (h[8]! & 0x3f) | 0x80
  const x = h.toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}
