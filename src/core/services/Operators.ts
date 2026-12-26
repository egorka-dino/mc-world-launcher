import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { offlineUuid } from '../offlineUuid'

/** A line of ops.json. Minecraft finds an operator by `uuid`; own servers are offline, so it follows from the nickname. */
export interface OperatorEntry { uuid: string; name: string; [key: string]: unknown }

const isEntry = (e: unknown): e is OperatorEntry => typeof (e as OperatorEntry | null)?.uuid === 'string' && typeof (e as OperatorEntry).name === 'string'

/** The operators of the server in `dir`, as its own ops.json says now; null — the file is there but cannot be understood. */
export async function readOperators(dir: string): Promise<OperatorEntry[] | null> {
  try {
    const list: unknown = JSON.parse(await readFile(join(dir, 'ops.json'), 'utf8'))
    return Array.isArray(list) && list.every(isEntry) ? list : null
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
}

export const isOperator = (list: readonly OperatorEntry[], nickname: string): boolean => list.some((e) => e.uuid.toLowerCase() === offlineUuid(nickname))

/** Only for a server that does not run: a running one keeps the list in memory and writes the file itself. */
export async function writeOperator(dir: string, list: readonly OperatorEntry[], nickname: string, on: boolean): Promise<OperatorEntry[]> {
  const uuid = offlineUuid(nickname), others = list.filter((e) => e.uuid.toLowerCase() !== uuid)
  const next = on ? [...others, { uuid, name: nickname, level: 4, bypassesPlayerLimit: false }] : others
  const file = join(dir, 'ops.json')
  await writeFile(`${file}.new`, `${JSON.stringify(next, null, 2)}\n`)
  await rename(`${file}.new`, file)
  return next
}

/** The operators whose rights work here: an entry with the UUID of a Minecraft account means nobody on an offline server. */
export const operatorNames = (list: readonly OperatorEntry[]): string[] => list.filter((e) => isOperator([e], e.name)).map((e) => e.name)

const YEAR_MS = 365 * 24 * 3600 * 1000

/**
 * `op` and `deop` look a nickname up in usercache.json, and one that is not there — at Mojang, which answers with the UUID of
 * somebody's account. So the operators are put there before the start: their rights can then be taken before they have joined.
 */
export async function rememberOperators(dir: string, list: readonly OperatorEntry[]): Promise<void> {
  const file = join(dir, 'usercache.json')
  const cached: unknown = JSON.parse(await readFile(file, 'utf8').catch(() => '[]'))
  if (!Array.isArray(cached)) return
  const names = operatorNames(list), known = new Set(names.map((n) => n.toLowerCase()))
  const expiresOn = `${new Date(Date.now() + YEAR_MS).toISOString().slice(0, 19).replace('T', ' ')} +0000`
  const others = cached.filter((e: { name?: unknown } | null) => !known.has(String(e?.name).toLowerCase()))
  await writeFile(file, JSON.stringify([...names.map((name) => ({ name, uuid: offlineUuid(name), expiresOn })), ...others]))
}

/** Who has no business entering the server with a nickname that gives rights: `host` and `operator` — whose nickname it is. */
export type NicknameRefusal = 'host' | 'operator'

/**
 * May a friend with this nickname come in? Anybody with the invite can type any nickname, and the server knows players only by it.
 * So the nickname of the host is never let in, and that of an operator only when MC World has confirmed it. The list is read at
 * every login: `/op` in the game counts at once. A list nobody can read could name anybody.
 */
export async function refuseNickname(dir: string, host: string | null, nickname: string, verified: boolean): Promise<NicknameRefusal | null> {
  if (host !== null && host.toLowerCase() === nickname.toLowerCase()) return 'host'
  if (verified) return null
  const list = await readOperators(dir)
  return !list || isOperator(list, nickname) ? 'operator' : null
}
