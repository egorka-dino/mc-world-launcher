import { appendFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Unsubscribe } from '@shared/ipc'
import type { GameState } from '@shared/lifecycle'
import type { Settings } from '@shared/settings'
import type { Clock, Logger, SystemInfo } from '../ports'
import type { DiagnosticsPaths, DiagnosticsService } from './types'

export const GAME_LOG_RING = 2000
export const GAME_LOG_KEEP = 5
/** Marker the log drawer uses to colour stderr lines (the `game:log` push carries lines only). */
export const STDERR_PREFIX = '[stderr] '

export interface DiagnosticsSnapshot {
  /** `installed` / `missing` / `partial` / `unknown`, from a diagnose done by the caller. */
  installStatus: string
  /** One line: path, version, arch of the Java that would be used, or why none. */
  java: string
}

export interface DiagnosticsServiceDeps {
  paths: DiagnosticsPaths
  redact: (text: string) => string
  clock: Clock
  logger: Logger
  /** Last lines of the launcher log, oldest first (FileLogger.tail). */
  launcherTail: (lines: number) => string[]
  appVersion: string
  system: SystemInfo
  settings: { get(): Settings }
  snapshot: () => Promise<DiagnosticsSnapshot>
  /** One line for the report: `Launcher update: <kind> <version?>`. */
  updateLine?: () => string
}

const stamp = (ms: number): string => new Date(ms).toISOString().replace(/[:.]/g, '-').replace('Z', '')

export class DiagnosticsServiceImpl implements DiagnosticsService {
  private ring: string[] = []
  private gameLogFile: string | null = null
  private readonly listeners = new Set<(stream: 'stdout' | 'stderr', line: string) => void>()

  constructor(private readonly d: DiagnosticsServiceDeps) {}

  paths(): DiagnosticsPaths {
    return this.d.paths
  }

  startGameLog(versionId: string): void {
    this.ring = []
    mkdirSync(this.d.paths.logsDir, { recursive: true })
    this.gameLogFile = join(this.d.paths.logsDir, `game-${stamp(this.d.clock.now())}.log`)
    try {
      writeFileSync(this.gameLogFile, `# game log for ${versionId}\n`)
      const old = readdirSync(this.d.paths.logsDir).filter((f) => /^game-.*\.log$/.test(f)).sort().slice(0, -GAME_LOG_KEEP)
      for (const f of old) rmSync(join(this.d.paths.logsDir, f), { force: true })
    } catch (e) {
      this.d.logger.warn('could not prepare the game log file', { error: String(e) })
    }
  }

  appendGameLine(stream: 'stdout' | 'stderr', line: string): void {
    const text = (stream === 'stderr' ? STDERR_PREFIX : '') + this.d.redact(line)
    this.ring.push(text)
    if (this.ring.length > GAME_LOG_RING) this.ring.splice(0, this.ring.length - GAME_LOG_RING)
    if (this.gameLogFile) {
      try {
        appendFileSync(this.gameLogFile, text + '\n')
      } catch {
        // a full disk must not stop the game log in memory
      }
    }
    for (const cb of [...this.listeners]) cb(stream, text)
  }

  recentLog(source: 'game' | 'launcher', lines: number): string[] {
    const all = source === 'game' ? this.ring : this.d.launcherTail(lines)
    return all.slice(-lines)
  }

  onGameLine(cb: (stream: 'stdout' | 'stderr', line: string) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  async collect(state: GameState | null): Promise<string> {
    const s = this.d.settings.get()
    const snap = await this.d.snapshot().catch((e: unknown) => ({ installStatus: 'unknown', java: `unavailable (${String(e)})` }))
    const sys = this.d.system
    const last = state === null ? 'unknown' : state.kind === 'error' ? `error ${state.error.code}${state.error.details ? ` (${state.error.details})` : ''}` : state.kind
    const out = [
      `MC World Launcher ${this.d.appVersion}`,
      `OS: ${sys.platform} ${sys.arch}, memory ${sys.totalMemoryMb} MB`,
      `Version: ${s.selectedVersion}, install status: ${snap.installStatus}`,
      `Java: ${snap.java}`,
      `Memory setting: ${s.memoryMb} MB`,
      `Java preference: ${s.java.mode === 'auto' ? 'auto' : `custom ${s.java.path}`}`,
      `Game dir: ${s.gameDir}`,
      `Last state: ${last}`,
      ...(this.d.updateLine ? [this.d.updateLine()] : []),
      '',
      '--- launcher log (last 50 lines) ---',
      ...this.d.launcherTail(50),
      '',
      '--- game log (last 100 lines) ---',
      ...this.ring.slice(-100),
    ].join('\n')
    return this.d.redact(out)
  }
}
