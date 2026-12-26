import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeAddress, parseServerAddress } from '@shared/servers'
import type { ServersDatEdit, ServersDatEntry, ServersDatFile, ServersDatItem } from '@core/ports'
import { checkIcon } from '../servers/serverPing'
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

function entriesOf(root: NbtCompound): NbtTag[] {
  const list = root.get('servers')
  const valid = list === undefined || (list.type === TAG.List && (list.value.length === 0 || list.value[0]!.type === TAG.Compound))
  if (!valid) throw new NbtError('servers.dat has no list of servers') // not what the game writes: leave the file alone
  return list?.type === TAG.List ? list.value : []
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
  const entries = entriesOf(root)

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

const textOf = (entry: NbtCompound, key: string): string | null => {
  const tag = entry.get(key)
  return tag?.type === TAG.String ? tag.value : null
}
const isHidden = (entry: NbtCompound): boolean => {
  const tag = entry.get('hidden')
  return tag?.type === TAG.Byte && tag.value !== 0
}
const addressOf = (entry: NbtTag): string | null => {
  const ip = ipOf(entry)
  return ip === null ? null : parseServerAddress(ip)
}

export function readItems(root: NbtCompound): ServersDatItem[] {
  return entriesOf(root).flatMap((entry) => {
    if (entry.type !== TAG.Compound) return []
    const icon = textOf(entry.value, 'icon')
    return [{ address: addressOf(entry), name: textOf(entry.value, 'name') ?? '', hidden: isHidden(entry.value), icon: icon && checkIcon(`data:image/png;base64,${icon}`) }]
  })
}

/** Only the entries named in `edit` change (pure). Entries that are not touched keep their place and every key. */
export function applyEdit(existing: NbtCompound | null, edit: ServersDatEdit): NbtCompound {
  const root: NbtCompound = new Map(existing ?? [])
  const remove = new Set(edit.remove)
  const add = new Map(edit.add.map((entry) => [parseServerAddress(entry.ip), entry]))
  const renamed = new Set<string>()
  const entries = entriesOf(root).flatMap((entry): NbtTag[] => {
    const address = addressOf(entry)
    if (address === null || entry.type !== TAG.Compound) return [entry]
    if (remove.has(address)) return []
    const added = isHidden(entry.value) ? add.get(address) : undefined
    // The list may have the same address twice: the launcher shows the first one, so that one is renamed.
    const name = added?.name ?? (isHidden(entry.value) || renamed.has(address) ? undefined : edit.rename.get(address))
    if (name === undefined) return [entry]
    renamed.add(address)
    const value: NbtCompound = new Map(entry.value)
    value.set('name', nbtString(name))
    if (added) {
      value.set('hidden', nbtByte(0))
      add.delete(address)
    }
    return [{ type: TAG.Compound, value }]
  })
  for (const { name, ip } of add.values()) {
    entries.push({ type: TAG.Compound, value: new Map([['hidden', nbtByte(0)], ['ip', nbtString(ip)], ['name', nbtString(name)]]) })
  }
  root.set('servers', { type: TAG.List, elementType: TAG.Compound, value: entries })
  return root
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/** servers.dat in the game folder, read and written the way the game does (uncompressed NBT, `servers.dat_old` backup). */
export class FileServersDat implements ServersDatFile {
  /** One change at a time: each reads the file, decides and writes it back. */
  private last: Promise<unknown> = Promise.resolve()

  sync(gameDir: string, wanted: readonly ServersDatEntry[], previouslyManaged: readonly string[]): Promise<{ managed: string[]; changed: boolean }> {
    return this.inTurn(async () => {
      const file = await read(gameDir)
      const { root, managed } = mergeServersDat(file?.root ?? null, wanted, previouslyManaged)
      if (!file && wanted.length === 0) return { managed, changed: false }
      return { managed, changed: await write(gameDir, file, root) }
    })
  }

  edit(gameDir: string, decide: (items: ServersDatItem[] | null) => ServersDatEdit | null): Promise<ServersDatItem[] | null> {
    return this.inTurn(async () => {
      const file = await read(gameDir)
      const items = file && readItems(file.root)
      const edit = decide(items)
      if (!edit || edit.remove.length + edit.rename.size + edit.add.length === 0) return items
      const root = applyEdit(file?.root ?? null, edit)
      await write(gameDir, file, root)
      return readItems(root)
    })
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.last.then(work)
    this.last = run.catch(() => undefined)
    return run
  }
}

interface ReadFile {
  bytes: Uint8Array
  name: string
  root: NbtCompound
}

/** Null when there is no file. An unreadable file is the player's data: it throws here and is left untouched. */
async function read(gameDir: string): Promise<ReadFile | null> {
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await readFile(join(gameDir, 'servers.dat')))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return null
  }
  return bytes.length > 0 ? { bytes, ...readNbt(bytes) } : { bytes, name: '', root: new Map() }
}

/** Returns whether the file changed. */
async function write(gameDir: string, original: ReadFile | null, root: NbtCompound): Promise<boolean> {
  const bytes = writeNbt(root, original?.name ?? '')
  if (original && sameBytes(original.bytes, bytes)) return false
  const file = join(gameDir, 'servers.dat')
  await mkdir(gameDir, { recursive: true })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmp, bytes)
    if (original) await copyFile(file, join(gameDir, 'servers.dat_old'))
    await rename(tmp, file)
  } finally {
    await rm(tmp, { force: true })
  }
  return true
}
