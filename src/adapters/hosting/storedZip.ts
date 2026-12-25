import { LauncherError } from '@shared/errors'
import { crc32 } from 'node:zlib'

/**
 * Reads the ZIP files the MC-World site makes (app/server/datapack-zip.ts there): only stored entries, no comments, no links, no
 * encryption. Such a file cannot unpack into more than it weighs. Anything else, and any name that is not a plain relative path of small Latin letters, is
 * refused as a whole.
 */
export interface ZipEntry { path: string; content: Buffer }

const NAME = /^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/
/** Names Windows keeps for devices, with any extension. */
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/
export const isSafePath = (path: string): boolean =>
  path.length <= 200 && NAME.test(path) && path.split('/').every((part) => !/^\.+$/.test(part) && !part.endsWith('.') && !DEVICE.test(part))

const bad = (why: string): LauncherError => new LauncherError('CHECKSUM_MISMATCH', { details: `the file from MC World is not accepted: ${why}` })

export function readStoredZip(zip: Buffer, maxEntries = 20_000): ZipEntry[] {
  const end = zip.length - 22
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50 || zip.readUInt16LE(end + 20) !== 0) throw bad('no ending')
  const count = zip.readUInt16LE(end + 10), size = zip.readUInt32LE(end + 12), start = zip.readUInt32LE(end + 16)
  if (zip.readUInt32LE(end + 4) !== 0 || zip.readUInt16LE(end + 8) !== count || start + size !== end || count > maxEntries) throw bad('wrong list')
  const seen = new Set<string>()
  const entries: ZipEntry[] = []
  let at = start, body = 0
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || zip.readUInt32LE(at) !== 0x02014b50) throw bad('wrong list')
    const flags = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10), crc = zip.readUInt32LE(at + 16), packed = zip.readUInt32LE(at + 20), length = zip.readUInt32LE(at + 24)
    const named = zip.readUInt16LE(at + 28), offset = zip.readUInt32LE(at + 42)
    if (method !== 0 || packed !== length || (flags & ~0x800) !== 0 || zip.readUInt16LE(at + 30) || zip.readUInt16LE(at + 32) || zip.readUInt32LE(at + 38)) throw bad('not a plain entry')
    const name = zip.subarray(at + 46, at + 46 + named)
    const path = name.toString('latin1')
    if (!isSafePath(path) || seen.has(path)) throw bad('a path')
    seen.add(path)
    // Entries lie one after another, and the local name is the same: nothing is hidden between them.
    if (offset !== body || offset + 30 + named + length > start || zip.readUInt32LE(offset) !== 0x04034b50 || zip.readUInt16LE(offset + 8) !== 0 || zip.readUInt16LE(offset + 26) !== named || zip.readUInt16LE(offset + 28) !== 0 ||
      !zip.subarray(offset + 30, offset + 30 + named).equals(name)) throw bad('an entry')
    const content = zip.subarray(offset + 30 + named, offset + 30 + named + length)
    if (crc32(content) !== crc) throw bad('a checksum')
    entries.push({ path, content })
    body = offset + 30 + named + length
    at += 46 + named
  }
  if (at !== end || body !== start) throw bad('extra data')
  // A name cannot be a file and a folder at once.
  for (const { path } of entries) for (let cut = path.lastIndexOf('/'); cut > 0; cut = path.lastIndexOf('/', cut - 1)) if (seen.has(path.slice(0, cut))) throw bad('a path')
  return entries
}
