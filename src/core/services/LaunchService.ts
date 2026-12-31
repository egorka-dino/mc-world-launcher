import { randomUUID } from 'node:crypto'
import { serverAddress } from '@shared/serverAddress'
import { PLAYTIME_PROCESS_TAG } from './Playtime'
import type { Playtime } from './Playtime'
import { LauncherError } from '@shared/errors'
import type { GameProcessHandle, GameProcessLauncher, Logger } from '../ports'
import type { LaunchService, SettingsService } from './types'

/** The game process this launcher started; kept on disk so a restarted launcher can find it again (review finding 3). */
export interface RunningGameRecord {
  pid: number
  startedAt: number
  versionId: string
  javaPath: string
  gameDir: string
  /** OS process creation time, used with the command line to identify the game after a restart. */
  processStart: string
  playtimeId?: string
}

export interface RunningGameRegistry {
  save(record: RunningGameRecord): void
  load(): RunningGameRecord | null
  clear(): void
}

/** Start time and command line of a live process; null when there is no such process. Rejects when the lookup itself failed. */
export type ProcessInspector = (pid: number, includeLegacyStart?: boolean) => Promise<{ started: string; command: string; legacyStarted?: string } | null>

function commandIncludesPath(command: string, path: string): boolean {
  if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(path)) return command.includes(path)
  // XMCL can change Windows path separators when constructing the Java arguments.
  const normalize = (value: string): string => value.replaceAll('\\', '/').toLowerCase()
  return normalize(command).includes(normalize(path))
}

export interface LaunchServiceDeps {
  launcher: GameProcessLauncher
  settings: Pick<SettingsService, 'get'>
  logger: Logger
  /** SIGTERM → SIGKILL grace period (10 s in production). */
  killTimeoutMs?: number
  /** Persisting the running game and recognising it again after a launcher restart. */
  registry?: RunningGameRegistry
  inspect?: ProcessInspector
  adopt?: (pid: number) => GameProcessHandle
  playtime?: Playtime
  clock?: { now(): number }
}

/** One game process at a time. Duplicate starts are rejected (second layer after the single-instance lock). */
export class LaunchServiceImpl implements LaunchService {
  private handle: GameProcessHandle | null = null
  private starting = false
  private exitWaiters: (() => void)[] = []

  constructor(private readonly d: LaunchServiceDeps) {}

  isRunning(): boolean {
    return this.handle !== null || this.starting
  }

  async start(req: Parameters<LaunchService['start']>[0]): Promise<GameProcessHandle> {
    if (this.isRunning()) throw new LauncherError('ALREADY_RUNNING')
    this.starting = true
    try {
      const { gameDir, memoryMb } = this.d.settings.get()
      const playtimeId = this.d.playtime && randomUUID()
      const handle = await this.d.launcher.start({
        gameDir, versionId: req.versionId, javaPath: req.java.path, memoryMb, session: req.session,
        ...(playtimeId ? { playtimeId } : {}),
        ...(req.server ? { server: req.server } : {}),
        ...(req.seedWorld ? { seedWorld: req.seedWorld } : {}),
        ...(req.fabricModsFile ? { fabricModsFile: req.fabricModsFile } : {}),
        ...(req.fabricModsFolder ? { fabricModsFolder: req.fabricModsFolder } : {}),
      })
      const target = req.seedWorld
        ? { kind: 'world' as const, name: `Сид ${req.seedWorld.seed}` }
        : req.server
          ? { kind: 'server' as const, name: req.serverName ?? serverAddress({ address: req.server.host, port: req.server.port }) }
          : undefined
      this.track(handle)
      if (playtimeId && this.d.playtime) {
        this.d.playtime.track(handle, req.playtimeVersion ?? req.versionId, target, playtimeId)
        if (this.handle === handle) {
          this.d.playtime.startObserver(handle.pid, playtimeId)
          // The nonce proves identity even if the launcher closes before the OS start-time lookup finishes.
          this.d.registry?.save({ pid: handle.pid, versionId: req.versionId, javaPath: req.java.path, gameDir,
            startedAt: this.d.clock?.now() ?? Date.now(), processStart: '', playtimeId })
        }
      }
      void this.remember(handle, req.versionId, req.java.path, gameDir, playtimeId)
      return handle
    } finally {
      this.starting = false
    }
  }

  private track(handle: GameProcessHandle): void {
    this.handle = handle
    handle.onExit((code, signal) => {
      this.d.logger.info('game exited', { code, signal })
      if (this.handle === handle) {
        this.handle = null
        this.d.registry?.clear()
      }
      for (const w of this.exitWaiters.splice(0)) w()
    })
  }

  private async remember(handle: GameProcessHandle, versionId: string, javaPath: string, gameDir: string, playtimeId?: string): Promise<void> {
    const { registry, inspect } = this.d
    if (!registry || !inspect) return
    const info = await inspect(handle.pid).catch((e: unknown) => {
      // Saved without a start time: a restarted launcher then matches on the command line alone.
      this.d.logger.warn('could not read the game process start time', { pid: handle.pid, error: String(e) })
      return null
    })
    if (this.handle !== handle) return // already gone
    registry.save({ pid: handle.pid, startedAt: this.d.clock?.now() ?? Date.now(), versionId, javaPath, gameDir, processStart: info?.started ?? '', ...(playtimeId ? { playtimeId } : {}) })
  }

  /**
   * After a launcher restart: is the game started by the previous run still alive? Only a process whose start time and command line
   * match the saved record (same Java, same `--gameDir`) is taken over; a reused pid is not. Returns the record and a handle that
   * can stop it, or null (and forgets the record).
   */
  async recover(): Promise<{ handle: GameProcessHandle; record: RunningGameRecord } | null> {
    const { registry, inspect, adopt } = this.d
    if (!registry || !inspect || !adopt || this.isRunning()) return null
    const record = registry.load()
    if (!record) return null
    let info: Awaited<ReturnType<ProcessInspector>>
    try {
      info = await inspect(record.pid, !record.processStart.startsWith('UTC:'))
    } catch (e) {
      // Could not check: keep the record so the next launcher start can try again, but do not take over an unverified pid.
      this.d.logger.warn('could not check the game left running by the previous launcher run', { pid: record.pid, error: String(e) })
      return null
    }
    const same =
      info !== null &&
      commandIncludesPath(info.command, record.javaPath) &&
      info.command.includes('--gameDir') &&
      commandIncludesPath(info.command, record.gameDir) &&
      (record.processStart === ''
        ? (!record.playtimeId || info.command.includes(PLAYTIME_PROCESS_TAG + record.playtimeId))
        : (info.started === record.processStart || info.legacyStarted === record.processStart))
    if (!same) {
      registry.clear()
      return null
    }
    const handle = adopt(record.pid)
    if (info && record.processStart && this.d.playtime) {
      const playtimeId = this.d.playtime.track(handle, record.versionId, undefined, record.playtimeId, true)
      if (playtimeId !== record.playtimeId || info.started !== record.processStart) {
        registry.save({ ...record, playtimeId, processStart: info.started })
      }
    }
    this.track(handle)
    this.d.logger.info('took over a running game from the previous launcher run', { pid: record.pid, versionId: record.versionId })
    return { handle, record }
  }

  /** SIGTERM, then SIGKILL after the grace period; resolves when the process is gone. */
  async stop(): Promise<void> {
    const handle = this.handle
    if (!handle) return
    const gone = new Promise<void>((resolve) => this.exitWaiters.push(resolve))
    handle.kill('SIGTERM')
    const timer = setTimeout(() => {
      this.d.logger.warn('game ignored SIGTERM; sending SIGKILL')
      handle.kill('SIGKILL')
    }, this.d.killTimeoutMs ?? 10_000)
    try {
      await gone
    } finally {
      clearTimeout(timer)
    }
  }
}
