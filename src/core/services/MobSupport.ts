import { LauncherError, isLauncherError } from '@shared/errors'
import type { HostedConfig, HostedFeature } from '@shared/friends'
import { mobsPossible } from '@shared/friends'
import type { AddonKind } from '@shared/mods'
import type { LinkError } from '@shared/linkProtocol'
import type { Logger } from '../ports'
import type { AddonMove } from './Addons'
import type { HostedServerController } from './HostedServer'

/** One copy: the name of its folder in the folder of the server, and the id written inside it. */
export interface CopyPlace { name: string; id: string }

/** The copy of a world and its settings beside it, and the way back from it. Nothing that the launcher has not made is removed or written over. */
export interface ServerCopy {
  /** What lies in the folder of the server now, by name, and in its folder of plugins, as `plugins/<name>`. */
  names(dir: string): Promise<string[]>
  /** Bytes that the copy and the new files take, and bytes that are free. `paper` — Paper already works here, only the plugins are new. */
  space(dir: string, level: string, paper: boolean): Promise<{ need: number; free: number }>
  /** A name nobody has, which cannot be the world. */
  place(dir: string, level: string): Promise<CopyPlace>
  /** One complete copy; the previous one goes away only when the new one is ready. */
  make(dir: string, level: string, place: CopyPlace): Promise<void>
  /** Takes away a copy that was not finished; a complete one stays. */
  discard(dir: string, place: CopyPlace): Promise<void>
  /**
   * Puts the copied world and settings in place of the changed ones and keeps the copy. May be repeated after a failure. `whole` — the parts of
   * the world that have come since the copy go too.
   */
  restore(dir: string, level: string, place: CopyPlace, whole?: boolean): Promise<void>
  /** A complete copy with the plugins or mods too, when there is room for it. `keep` — an earlier copy that must not go yet. */
  save(dir: string, level: string, kind: AddonKind, keep?: CopyPlace): Promise<void>
  /** The copy the owner can go back to. */
  latest(dir: string, level: string): Promise<(CopyPlace & { madeAt: string }) | null>
  /** Takes away a copy that nobody needs any more. */
  drop(dir: string, place: CopyPlace): Promise<void>
  /** Takes away the copies that were not finished. */
  tidy(dir: string): Promise<void>
  /** Takes away the files the launcher has put since `before`, and puts back those it has moved aside. */
  clean(dir: string, before: string[]): Promise<void>
  /** Ends the server that outlived a launcher which was killed. */
  endStray(pid: number): Promise<void>
}

/** Written before anything is touched. While it is there, the world may be half changed and no server may open it. */
export interface ServerChange {
  /** `apply` — the copy is complete and the new server may have changed the world. */
  step: 'prepare' | 'apply'
  before: string[]
  level: string
  /** Where the copy is, or was going to be. */
  copy: CopyPlace
  pid?: number
}
export interface ChangingServer { config: HostedConfig; features?: HostedFeature[]; change?: ServerChange | undefined; changeFailed?: LinkError | undefined }

export interface MobSupportHost {
  saved(id: string): ChangingServer
  list(): (ChangingServer & { id: string })[]
  patch(id: string, patch: Partial<ChangingServer>): void
  dir(id: string): string
  level(id: string): Promise<string>
  /** Starts the server and waits until it works; nobody is told about it yet. */
  begin(id: string, features: HostedFeature[], spawned: (pid: number) => void): Promise<number>
  /** Makes the host an operator under the nickname of now. */
  crown(id: string): Promise<void>
  /** Does with the files what the owner has decided about the plugins while the server was working. */
  settle(id: string): Promise<AddonMove[]>
  /** Lets the friends in. */
  open(id: string, port: number): void
  halt(): Promise<void>
  running(id: string): boolean
  closing(): boolean
  changed(): void
}

export type MobSupportStep = 'files' | 'copy' | 'launch' | 'back'
export type MobSupportState =
  | { state: 'on' }
  | { state: 'working'; step: MobSupportStep; progress?: number | undefined }
  /** `failed` — how the latest try ended; `broken` — the world is not back yet, the next start brings it back. */
  | { state: 'off'; failed?: LinkError | undefined; broken?: true }

interface Job { id: string; step: MobSupportStep; progress?: number | undefined; abort: AbortController; done: Promise<void> }

export class PlayersOnline extends Error {
  constructor(readonly players: string[]) { super('people play') }
}

const reasonOf = (e: unknown): LinkError => {
  if (e instanceof PlayersOnline) return 'PLAYERS_ONLINE'
  if (!isLauncherError(e)) return 'FAILED'
  if (e.code === 'DISK_FULL') return 'NO_SPACE'
  if (e.code === 'CANCELLED') return 'CANCELLED'
  if (['NETWORK_OFFLINE', 'DOWNLOAD_FAILED', 'CHECKSUM_MISMATCH'].includes(e.code)) return 'DOWNLOAD_FAILED'
  return e.code === 'LAUNCH_FAILED' || e.code === 'GAME_CRASHED' ? 'START_FAILED' : 'FAILED'
}

/**
 * Gives a server the support of mobs. A Paper server gets the pinned plugins. The world of a Vanilla one is opened by Paper from now on:
 * Paper changes the way it is stored, and Vanilla cannot read it afterwards. Either way a complete copy comes first and any failure puts it back.
 */
export class MobSupport {
  private job: Job | null = null
  private readonly returning = new Map<string, Promise<void>>()

  constructor(private readonly d: { host: MobSupportHost; server: HostedServerController; copy: ServerCopy; logger: Logger; pauseMs?: number | undefined }) {}

  /** The server being changed now. */
  get busy(): string | null { return this.job?.id ?? null }

  state(id: string): MobSupportState {
    const { features, change, changeFailed } = this.d.host.saved(id)
    if (this.job?.id === id) return { state: 'working', step: this.job.step, progress: this.job.progress }
    if (features?.includes('mobs')) return { state: 'on' }
    if (this.returning.has(id)) return { state: 'working', step: 'back' }
    return { state: 'off', failed: changeFailed, ...(change ? { broken: true as const } : {}) }
  }

  /** Begins and returns at once; asked again meanwhile, it changes nothing. `then` — the state the owner was promised. */
  enable(id: string, then: 'running' | 'stopped', evenWithPlayers: boolean): MobSupportState {
    const { host } = this.d, now = this.state(id)
    if (now.state !== 'off') return now
    if (!mobsPossible(host.saved(id).config)) throw new LauncherError('INVALID_INPUT', { details: 'this server cannot have mobs' })
    if (this.job) throw new LauncherError('ALREADY_RUNNING')
    const job: Job = { id, step: 'files', abort: new AbortController(), done: Promise.resolve() }
    this.job = job
    job.done = this.run(job, then, evenWithPlayers).catch((e: unknown) => this.d.logger.error('support of mobs: the way back has failed', { error: String(e) })).finally(() => {
      if (this.job === job) this.job = null
      host.changed()
    })
    host.changed()
    return this.state(id)
  }

  /** The owner stops or removes the server: the old world comes back first. */
  async cancel(id: string): Promise<void> {
    const job = this.job
    if (job?.id === id) {
      job.abort.abort()
      if (job.step !== 'files') await this.d.host.halt()
      await job.done
    }
    await this.returning.get(id)?.catch(() => undefined)
  }

  /** The launcher closes. What was not finished is put back by the next launch. */
  close(): void { this.job?.abort.abort() }

  /** After a launch: whatever the previous one has left half done. */
  recover(): void {
    for (const { id, change } of this.d.host.list()) if (change) void this.whole(id).catch((e: unknown) => this.d.logger.error('support of mobs: could not put the world back', { error: String(e) }))
  }

  /** Before any start: no server opens a half-changed world. */
  async whole(id: string): Promise<void> {
    if (!this.d.host.saved(id).change) return
    let work = this.returning.get(id)
    if (!work) {
      work = this.back(id, 'INTERRUPTED', true).finally(() => { this.returning.delete(id); this.d.host.changed() })
      this.returning.set(id, work)
      this.d.host.changed()
    }
    await work
  }

  private step(job: Job, step: MobSupportStep, progress?: number): void {
    job.step = step
    job.progress = progress
    this.d.host.changed()
  }

  private async run(job: Job, then: 'running' | 'stopped', evenWithPlayers: boolean): Promise<void> {
    const { host, server, copy, logger } = this.d, { id } = job, { signal } = job.abort
    const go = () => { if (signal.aborted || host.closing()) throw new LauncherError('CANCELLED') }
    const dir = host.dir(id)
    let stopped = false
    try {
      await this.whole(id)
      if (!host.running(id)) await host.settle(id)
      const level = await host.level(id), place = await copy.place(dir, level)
      let before = await copy.names(dir)
      host.patch(id, { change: { step: 'prepare', before, level, copy: place }, changeFailed: undefined })
      const { need, free } = await copy.space(dir, level, host.saved(id).config.type === 'paper' && before.includes('libraries'))
      if (free < need) throw new LauncherError('DISK_FULL', { details: `the copy of the world needs ${need} bytes, ${free} are free` })
      go()
      const { config, features = [] } = host.saved(id), next: HostedFeature[] = [...features, 'mobs']
      // The downloads come before the stop: without the internet the players do not even notice.
      await server.prepare(dir, config, next, (progress) => this.step(job, 'files', progress), signal)
      go()
      if (host.running(id)) {
        const players = (await server.console.list()) ?? server.state().players
        if (players.length && !evenWithPlayers) throw new PlayersOnline(players)
        go()
        stopped = true
        this.step(job, 'copy')
        await host.halt()
        // The way back leads to the plugins as the owner wants them now.
        const moves = await host.settle(id), gone = new Set(moves.map(([from]) => `plugins/${from}`))
        if (moves.length) {
          before = [...before.filter((name) => !gone.has(name)), ...moves.flatMap(([, to]) => (to === null ? [] : [`plugins/${to}`]))]
          host.patch(id, { change: { step: 'prepare', before, level, copy: place } })
        }
      }
      this.step(job, 'copy')
      go()
      // The copy comes back with its list of operators: it must not bring back an old nickname of the host.
      await host.crown(id)
      await copy.make(dir, level, place)
      go()
      const change: ServerChange = { step: 'apply', before, level, copy: place }
      host.patch(id, { change })
      this.step(job, 'launch')
      const port = await host.begin(id, next, (pid) => host.patch(id, { change: { ...change, pid } }))
      await this.answers()
      go()
      // From here on it is a server with mobs, whatever happens next.
      host.patch(id, { features: next, change: undefined, changeFailed: undefined })
      logger.info('support of mobs added', { then })
      if (then === 'running') host.open(id, port)
      else await host.halt()
    } catch (e) {
      // The launcher is closing: there may be no time for a big world, so the next launch puts it back.
      if (host.closing()) return
      const reason = signal.aborted ? 'CANCELLED' : reasonOf(e)
      logger.warn('support of mobs was not added', { reason, error: String(e), details: isLauncherError(e) ? e.details : undefined })
      if (stopped || host.saved(id).change?.step === 'apply') {
        this.step(job, 'back')
        await host.halt()
        // The failure was of the new server, and it is gone.
        server.forgetError()
      }
      await this.back(id, reason)
      if (stopped && !signal.aborted && !host.closing()) {
        await host.begin(id, host.saved(id).features ?? [], () => undefined).then((port) => host.open(id, port), (error: unknown) => logger.warn('the server did not start again', { error: String(error) }))
      }
    }
  }

  /** `stray` — an earlier launcher has begun it, and its server may still be there. */
  private async back(id: string, reason: LinkError, stray = false): Promise<void> {
    const { host, copy } = this.d, { change } = host.saved(id), dir = host.dir(id)
    try {
      if (stray && change?.pid !== undefined) await copy.endStray(change.pid)
      if (change?.step === 'apply') await copy.restore(dir, change.level, change.copy)
      else if (change) await copy.discard(dir, change.copy)
      if (change) await copy.clean(dir, change.before)
    } catch (e) {
      host.patch(id, { changeFailed: reason })
      throw e
    }
    host.patch(id, { change: undefined, changeFailed: reason })
  }

  /** The server works, but do the plugins? Paper starts without a plugin that could not load. */
  private async answers(): Promise<void> {
    const { server } = this.d
    const broken = server.log().find((line) => /(?:Could not load|Error occurred while enabling) .*(?:better-?mo(?:del|b)|mcw-?mob-?pack)/i.test(line))
    if (broken) throw new LauncherError('LAUNCH_FAILED', { details: broken })
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, this.d.pauseMs ?? 1000))
      let heard = false
      const lines = await server.console.plain('mcwmob mcworld_check Nobody', (message) => (heard = /^mcwmob (?:ok|unknown|offline|failed)$/.test(message)) || /^Unknown/.test(message))
      if (heard) return
      if (lines === null) break
    }
    throw new LauncherError('LAUNCH_FAILED', { details: 'the plugins for mobs do not answer' })
  }
}
