import { inflateRawSync } from 'node:zlib'
import { parseDocument } from 'yaml'
import type { AddonKind } from '@shared/mods'

/** What a plugin or a mod says about itself inside its JAR. The code in it is never run here. */
export interface JarInfo {
  /** The name of the plugin or the id of the mod, then the other names it answers to. In small letters. */
  ids: string[]
  /** The mods packed inside it. */
  inside: string[]
  /** Their versions, by every name they answer to. */
  carried: Record<string, string[]>
  name: string
  version: string
  description: string
  /** What it cannot start without, as it is written there. */
  needs: string[]
  /** The versions of `needs` it agrees to, as Fabric writes them; any of the texts is enough. Empty for plugins. */
  ranges: Record<string, string[]>
  /** What it refuses to work with, written in the same way. */
  breaks: Record<string, string[]>
  /** The oldest Paper a plugin works with; null — it does not say. */
  api: string | null
  /** A mod that only the game loads: a server does not even look at it. */
  client: boolean
  /** A mod that only a server loads. */
  server: boolean
}

/** Part of the server or of Fabric itself. */
export const BUILT_IN = new Set(['minecraft', 'java', 'fabricloader', 'fabric-loader', 'mixinextras'])

const MAX_ENTRY = 64 * 1024 * 1024, MAX_META = 1024 * 1024
const MAX_INSIDE = 512, MAX_INSIDE_BYTES = 256 * 1024 * 1024

/** The names in the central directory with the way to their content; null — not a ZIP. Damaged entries are simply not there. */
function openZip(zip: Buffer): ((name: string, limit: number) => Buffer | null) | null {
  let end = -1
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) if (zip.readUInt32LE(at) === 0x06054b50) { end = at; break }
  if (end < 0) return null
  const count = zip.readUInt16LE(end + 10), entries = new Map<string, { method: number; packed: number; size: number; offset: number }>()
  let at = zip.readUInt32LE(end + 16)
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || zip.readUInt32LE(at) !== 0x02014b50) return null
    const named = zip.readUInt16LE(at + 28)
    entries.set(zip.toString('utf8', at + 46, at + 46 + named), {
      method: zip.readUInt16LE(at + 10), packed: zip.readUInt32LE(at + 20), size: zip.readUInt32LE(at + 24), offset: zip.readUInt32LE(at + 42),
    })
    at += 46 + named + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return (name, limit) => {
    const entry = entries.get(name)
    if (!entry || entry.size > limit || entry.offset + 30 > zip.length || zip.readUInt32LE(entry.offset) !== 0x04034b50) return null
    const start = entry.offset + 30 + zip.readUInt16LE(entry.offset + 26) + zip.readUInt16LE(entry.offset + 28)
    const packed = zip.subarray(start, start + entry.packed)
    if (packed.length !== entry.packed) return null
    if (entry.method === 0) return packed
    if (entry.method !== 8) return null
    try {
      return inflateRawSync(packed, { maxOutputLength: limit })
    } catch {
      return null
    }
  }
}

type Data = Record<string, unknown>
const isData = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
/** As Fabric writes versions: any of the texts is enough, and an empty one means any version. */
const ranges = (value: unknown): Record<string, string[]> =>
  Object.fromEntries(Object.entries(isData(value) ? value : {}).map(([name, range]) => [name.toLowerCase(), (Array.isArray(range) ? range : [range]).map(text)]))
const words = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).map(text).filter(Boolean)
/** One line without control characters: it is shown on the screen. */
const line = (value: unknown, max: number): string => text(value).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max)

function yaml(content: Buffer | null): Data | null {
  if (!content) return null
  try {
    const value: unknown = parseDocument(content.toString('utf8'), { uniqueKeys: false, logLevel: 'silent' }).toJS({ maxAliasCount: 10 })
    return isData(value) ? value : null
  } catch {
    return null
  }
}

function plugin(read: (name: string, limit: number) => Buffer | null): JarInfo | null {
  // Paper looks at its own file first.
  const own = yaml(read('paper-plugin.yml', MAX_META)), data = own ?? yaml(read('plugin.yml', MAX_META))
  const name = line(data?.['name'], 80)
  if (!data || !name || !text(data['main'])) return null
  const server = isData(data['dependencies']) && isData(data['dependencies']['server']) ? data['dependencies']['server'] : {}
  const needs = own ? Object.entries(server).filter(([, how]) => !isData(how) || how['required'] !== false).map(([id]) => id) : words(data['depend'])
  return {
    ids: [name, ...words(data['provides'])].map((id) => id.toLowerCase()), inside: [], carried: {}, name, version: line(data['version'], 40),
    description: line(data['description'], 300), needs, ranges: {}, breaks: {}, api: line(data['api-version'], 20) || null, client: false, server: false,
  }
}

function json(content: Buffer | null): Data | null {
  if (!content) return null
  const source = content.toString('utf8').replace(/^\uFEFF/, '')
  // Fabric forgives line breaks inside the texts.
  for (const attempt of [source, source.replace(/[\r\n\t]+/g, ' ')]) {
    try {
      const value: unknown = JSON.parse(attempt)
      return isData(value) ? value : null
    } catch {
      // the next attempt
    }
  }
  return null
}

function mod(read: (name: string, limit: number) => Buffer | null): JarInfo | null {
  const data = json(read('fabric.mod.json', MAX_META))
  const id = text(data?.['id'])
  if (!data || !/^[a-z][a-z0-9_-]{1,63}$/i.test(id)) return null
  const inside: string[] = [], carried: Record<string, string[]> = {}, depends = isData(data['depends']) ? data['depends'] : {}
  const queue = [{ data, read }]
  let bytes = 0
  while (queue.length && inside.length < MAX_INSIDE) {
    const outer = queue.shift()!
    for (const item of Array.isArray(outer.data['jars']) ? outer.data['jars'] : []) {
      const content = isData(item) ? outer.read(text(item['file']), MAX_ENTRY) : null
      if (!content || (bytes += content.length) > MAX_INSIDE_BYTES) continue
      const zip = openZip(content), found = zip && json(zip('fabric.mod.json', MAX_META))
      if (!zip || !found) continue
      const names = [text(found['id']), ...words(found['provides'])].filter(Boolean).map((name) => name.toLowerCase())
      inside.push(...names)
      for (const name of names) carried[name] = [...(Object.hasOwn(carried, name) ? carried[name]! : []), line(found['version'], 40)]
      queue.push({ data: found, read: zip })
    }
  }
  return {
    ids: [id, ...words(data['provides'])].map((name) => name.toLowerCase()), inside, carried, name: line(data['name'], 80) || id, version: line(data['version'], 40),
    description: line(data['description'], 300), needs: Object.keys(depends), ranges: ranges(depends), breaks: ranges(data['breaks']), api: null,
    client: data['environment'] === 'client', server: data['environment'] === 'server',
  }
}

/** null — not a plugin for Paper or not a mod for Fabric. */
export function readJar(bytes: Buffer, kind: AddonKind): JarInfo | null {
  try {
    const zip = openZip(bytes)
    return zip && (kind === 'plugin' ? plugin(zip) : mod(zip))
  } catch {
    // Offsets that lead out of the file.
    return null
  }
}
