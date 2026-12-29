import { z } from 'zod'
import { LauncherError, isLauncherError, publicError, toPublicError } from '@shared/errors'
import type { PublicError } from '@shared/errors'
import { friendModSchema } from '@shared/friendMods'
import type { FriendMod, JoinMods, MissingModsState } from '@shared/friendMods'
import type { Unsubscribe } from '@shared/ipc'
import { isLoopback, normalizeAddress, serverAddress } from '@shared/servers'
import type { JoinTarget } from '@shared/servers'
import type { KeyValueStore, Logger } from '../ports'
import type { FoundMod, JoinModsPort } from './JoinMods'

const STORE_KEY = 'serverMods'
const CONNECTING = /\bConnecting to ([^\s,]+), (\d+)/
// Fabric API in the game writes what is missing itself, in English. The reason of the refusal after it is in the language of the game.
const START = /Received unknown remote registr(?:y entries|ies) from server/
const ENTRY = /(?:Registry entry|Received unknown remote registry) \(([a-z0-9_.-]+):[^)]*\) (?:is missing from local registry|from server)/
const END = /Client disconnected with reason:/
// Without Fabric API in the game the server does it, always in English and only in the reason: the names stand on lines of their own.
const NO_API = /Client disconnected with reason: This server requires .*\bFabric API installed on your client/
const NAMESPACE = /^\s*([a-z0-9_.-]+)\s*$/
const NO_API_END = /Contact the server's administrator|^\s*\[/
const savedSchema = z.record(z.string(), z.object({ version: z.string(), mods: z.array(friendModSchema) }))

/** Trouble with a download, told as trouble with the mods and not with the files of Minecraft. */
export function modsError(e: unknown): PublicError {
  const error = toPublicError(e)
  return ['DOWNLOAD_FAILED', 'MOD_UNAVAILABLE', 'UNKNOWN'].includes(error.code) ? { ...publicError('SERVER_MODS_FAILED'), details: error.details ?? error.code } : error
}

export interface MissingModsDeps {
  store: KeyValueStore
  files: Pick<JoinModsPort, 'find' | 'installFound'>
  /** The latest game started by the launcher. */
  joined(): { target: JoinTarget | undefined; mods: JoinMods | undefined; version: string | undefined }
  logger: Logger
}

/**
 * For servers that cannot tell what they need (somebody else's, or a friend with an older launcher): the game's log names what was missing when
 * the server refused it. What the player installs then is kept for that server alone.
 */
export class MissingMods {
  private readonly listeners = new Set<(s: MissingModsState | null) => void>()
  private current: MissingModsState | null = null
  private ids: Set<string> | null = null
  /** The names come from the reason of the refusal. */
  private listed = false
  private address: { host: string; port: number } | null = null
  private place: { key: string; version: string } | null = null
  private found: FoundMod[] = []
  /** Grows with every refusal and dismissal: an answer to an earlier question is not shown. */
  private round = 0
  private abort: AbortController | null = null

  constructor(private readonly d: MissingModsDeps) {}

  state(): MissingModsState | null { return this.current }

  onChange(cb: (s: MissingModsState | null) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private set(next: MissingModsState | null): void {
    this.current = next
    for (const cb of [...this.listeners]) cb(next)
  }

  private saved(): z.infer<typeof savedSchema> {
    return savedSchema.safeParse(this.d.store.get(STORE_KEY)).data ?? {}
  }

  /** What the player has installed for this server. */
  modsFor(key: string, version: string): FriendMod[] {
    const saved = this.saved()[key]
    return saved?.version === version ? saved.mods : []
  }

  gameLine(line: string): void {
    const to = CONNECTING.exec(line)
    if (to) this.address = { host: to[1]!, port: Number(to[2]) }
    else if (START.test(line)) this.begin([])
    else if (NO_API.test(line)) this.begin(['fabric-api'], true)
    else if (this.ids) {
      const id = (this.listed ? NAMESPACE : ENTRY).exec(line)?.[1]
      if (id && id !== 'minecraft' && this.ids.size < 16) this.ids.add(id)
      if (!(this.listed ? NO_API_END : END).test(line)) return
      const ids = [...this.ids]
      this.ids = null
      if (ids.length) void this.look(ids)
    }
  }

  private begin(ids: string[], listed = false): void {
    this.ids = new Set(ids)
    this.listed = listed
  }

  /** Under which name the mods for this server are kept; null — the launcher does not know which server it was. */
  private where(): { key: string; version: string } | null {
    const { target, mods, version } = this.d.joined(), { address } = this
    if (!version || !address) return null
    if (mods && target?.host === address.host && target.port === address.port) return { key: mods.key, version }
    const text = normalizeAddress(serverAddress({ address: address.host.replace(/\.$/, ''), port: address.port }))
    // The port of a server on this computer is another one every time.
    return text && !isLoopback(text) ? { key: text, version } : null
  }

  private async look(ids: string[]): Promise<void> {
    const round = ++this.round
    this.abort?.abort()
    this.found = []
    this.place = this.where()
    this.d.logger.info('a server refused the game without its mods', { mods: ids })
    const mods = ids.map((id) => ({ id, title: null }))
    if (!this.place) return this.set({ mods, status: 'ready' })
    this.set({ mods, status: 'searching' })
    const { version } = this.place
    let error: PublicError | undefined
    const found = await Promise.all(ids.map((id) => this.d.files.find(id, version).catch((e: unknown) => {
      error = modsError(e)
      return null
    })))
    if (round !== this.round) return
    this.found = found.filter((one) => one !== null)
    this.set({ mods: ids.map((id, i) => ({ id, title: found[i]?.title ?? null })), status: 'ready', ...(error ? { error } : {}) })
  }

  /** Installs what was found, or looks again when the search itself has failed. */
  async install(): Promise<void> {
    const { current, place, round } = this
    if (!current || !place || current.status !== 'ready') throw new LauncherError('INVALID_INPUT', { details: 'nothing to install' })
    if (!this.found.length) return this.look(current.mods.map((mod) => mod.id))
    const { mods } = current, abort = (this.abort = new AbortController())
    this.set({ mods, status: 'installing', progress: 0 })
    try {
      const files = await this.d.files.installFound(this.found, place.version, (done, total) => {
        const progress = total ? Math.floor((done / total) * 100) / 100 : 0
        if (round === this.round && progress !== this.current?.progress) this.set({ mods, status: 'installing', progress })
      }, abort.signal)
      if (round !== this.round) return
      const all = this.saved(), before = this.modsFor(place.key, place.version)
      this.d.store.set(STORE_KEY, { ...all, [place.key]: { version: place.version, mods: [...before.filter((mod) => !files.some((file) => file.id === mod.id)), ...files] } })
      this.d.logger.info('mods for a server installed', { mods: files.map((mod) => `${mod.id} ${mod.version}`) })
      this.set({ mods, status: 'installed' })
    } catch (e) {
      if (round !== this.round) return
      this.d.logger.warn('could not install mods for a server', { error: isLauncherError(e) ? e.details ?? e.code : String(e) })
      this.set({ mods, status: 'ready', error: modsError(e) })
    }
  }

  dismiss(): void {
    this.round++
    this.abort?.abort()
    this.set(null)
  }
}
