import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeAddress } from '@shared/servers'
import type { ServersDatFile, ServersDatEntry } from '@core/ports'
import { NbtError, TAG, nbtByte, nbtString, readNbt, writeNbt } from './nbt'
import type { NbtCompound, NbtTag } from './nbt'

export interface MergeResult {
  root: NbtCompound
  /** Normalized addresses of the MC-World entries now in the file (remembered to tell them from the player's own). */
  managed: string[]
}

const ipOf = (entry: NbtTag): string | null => {
  if (entry.type !== TAG.Compound) return null
  const ip = entry.value.get('ip')
  return ip?.type === TAG.String ? ip.value : null
}

/**
 * Put the MC-World servers into the Multiplayer list stored in servers.dat (pure; ARCHITECTURE §15).
 *
 * - An entry is "ours" when its address (case-insensitive, `:25565` = no port) is in the current list or was written by us
 *   before (`previouslyManaged`). The game itself rewrites servers.dat with only the keys it knows, so a marker inside the
 *   entry would not survive; the address is the identity.
 * - Our servers come first, in the site's order. An existing entry is updated in place (name, address, visible) and keeps
 *   everything else (icon, resource pack choice, unknown keys). Duplicates of the same address are merged into one.
 * - Servers we wrote before that are no longer on the site are removed. Everything else (the player's own servers) is kept
 *   as it was, in the same order, after ours.
 */
export function mergeServersDat(existing: NbtCompound | null, wanted: readonly ServersDatEntry[], previouslyManaged: readonly string[]): MergeResult {
  const root: NbtCompound = new Map(existing ?? [])
  const list = root.get('servers')
  const valid = list === undefined || (list.type === TAG.List && (list.value.length === 0 || list.value[0]!.type === TAG.Compound))
  if (!valid) throw new NbtError('servers.dat has no list of servers') // not what the game writes: leave the file alone
  const entries = list?.type === TAG.List ? list.value : []

  const want = new Map<string, ServersDatEntry>()
  for (const w of wanted) {
    const key = normalizeAddress(w.ip)
    if (key && !want.has(key)) want.set(key, w)
  }
  const before = new Set(previouslyManaged.map((a) => normalizeAddress(a)).filter((a): a is string => a !== null))

  const reuse = new Map<string, NbtCompound>()
  const players: NbtTag[] = []
  for (const entry of entries) {
    const ip = ipOf(entry)
    const key = ip === null ? null : normalizeAddress(ip)
    if (key !== null && want.has(key)) {
      if (!reuse.has(key) && entry.type === TAG.Compound) reuse.set(key, entry.value)
    } else if (key !== null && before.has(key)) {
      // ours before, gone from the site now
    } else {
      players.push(entry)
    }
  }

  const ours: NbtTag[] = [...want].map(([key, w]) => {
    const value: NbtCompound = new Map(reuse.get(key) ?? [])
    value.set('name', nbtString(w.name))
    value.set('ip', nbtString(w.ip))
    // Quick play adds unknown servers as hidden entries (1.20+); ours must show in the list.
    if (value.has('hidden')) value.set('hidden', nbtByte(0))
    return { type: TAG.Compound, value }
  })

  root.set('servers', { type: TAG.List, elementType: TAG.Compound, value: [...ours, ...players] })
  return { root, managed: [...want.keys()] }
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/** servers.dat in the game folder, read and written the way the game does (uncompressed NBT, `servers.dat_old` backup). */
export class FileServersDat implements ServersDatFile {
  async sync(gameDir: string, wanted: readonly ServersDatEntry[], previouslyManaged: readonly string[]): Promise<{ managed: string[]; changed: boolean }> {
    const file = join(gameDir, 'servers.dat')
    let original: Uint8Array | null = null
    try {
      original = new Uint8Array(await readFile(file))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    // An unreadable file is the player's data: it throws here and is left untouched.
    const parsed = original && original.length > 0 ? readNbt(original) : null
    const { root, managed } = mergeServersDat(parsed?.root ?? null, wanted, previouslyManaged)
    const bytes = writeNbt(root, parsed?.name ?? '')
    if (original && sameBytes(original, bytes)) return { managed, changed: false }
    if (!original && wanted.length === 0) return { managed, changed: false }

    await mkdir(gameDir, { recursive: true })
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await writeFile(tmp, bytes)
      if (original) await copyFile(file, join(gameDir, 'servers.dat_old'))
      await rename(tmp, file)
    } finally {
      await rm(tmp, { force: true })
    }
    return { managed, changed: true }
  }
}
