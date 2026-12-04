import { LauncherError } from '@shared/errors'
import type { ResolvedJava } from '@shared/java'
import type { LaunchSession } from '@shared/session'
import type { GameProcessHandle, GameProcessLauncher, Logger } from '../ports'
import type { LaunchService, SettingsService } from './types'

export interface LaunchServiceDeps {
  launcher: GameProcessLauncher
  settings: Pick<SettingsService, 'get'>
  logger: Logger
  /** SIGTERM → SIGKILL grace period (10 s in production). */
  killTimeoutMs?: number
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

  async start(req: { versionId: string; java: ResolvedJava; session: LaunchSession }): Promise<GameProcessHandle> {
    if (this.isRunning()) throw new LauncherError('ALREADY_RUNNING')
    this.starting = true
    try {
      const { gameDir, memoryMb } = this.d.settings.get()
      const handle = await this.d.launcher.start({ gameDir, versionId: req.versionId, javaPath: req.java.path, memoryMb, session: req.session })
      this.handle = handle
      handle.onExit((code, signal) => {
        this.d.logger.info('game exited', { code, signal })
        if (this.handle === handle) this.handle = null
        for (const w of this.exitWaiters.splice(0)) w()
      })
      return handle
    } finally {
      this.starting = false
    }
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
