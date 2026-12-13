import { LauncherError } from '../../src/shared/errors'
import type { ResolvedJava } from '../../src/shared/java'
import type { InstallProgress, InstallStatus } from '../../src/shared/lifecycle'
import type { LaunchSession, SessionSummary } from '../../src/shared/session'
import type { Settings } from '../../src/shared/settings'
import { defaultSettings } from '../../src/shared/settings'
import type { GameProcessHandle } from '../../src/core/ports'
import type {
  DiagnosticsService,
  InstallationService,
  JavaResolution,
  JavaService,
  LaunchService,
  SessionService,
  SettingsService,
} from '../../src/core/services/types'
import type { Unsubscribe } from '../../src/shared/ipc'
import { settingsLimits } from '../../src/shared/settings'

export class FakeSettings implements SettingsService {
  value: Settings = { ...defaultSettings({ totalMemoryMb: 16384, gameDir: '/g' }), selectedVersion: '1.21.1' }
  private cbs = new Set<(s: Settings) => void>()
  get() { return structuredClone(this.value) }
  update(patch: Partial<Settings>) { this.value = { ...this.value, ...patch }; for (const cb of this.cbs) cb(this.get()); return this.get() }
  limits() { return settingsLimits(16384) }
  onChange(cb: (s: Settings) => void): Unsubscribe { this.cbs.add(cb); return () => this.cbs.delete(cb) }
}

export class FakeSession implements SessionService {
  nickname: string | null = 'Steve'
  get(): SessionSummary { return { nickname: this.nickname, uuid: this.nickname ? 'uuid' : null } }
  setNickname(n: string) { this.nickname = n; return this.get() }
  async launchSession(): Promise<LaunchSession> {
    if (!this.nickname) throw new LauncherError('NICKNAME_REQUIRED')
    return { name: this.nickname, uuid: 'uuid', accessToken: 't', userType: 'legacy' }
  }
  onChange(): Unsubscribe { return () => undefined }
}

export const JAVA: ResolvedJava = { path: '/j/bin/java', version: '21.0.13.1', major: 21, arch: 'arm64', source: 'managed' }

export class FakeJava implements JavaService {
  installed = false
  ensureCalls = 0
  failEnsure: Error | undefined
  /** Report progress events during ensure. */
  progress: InstallProgress[] = [{ step: 'java', phase: 'runtime', doneBytes: 10, totalBytes: 100, doneFiles: 1, totalFiles: 10 }]
  async requirement() { return { component: 'java-runtime-delta', major: 21 } }
  async resolve(): Promise<JavaResolution> { return this.installed ? { found: JAVA } : { missing: { component: 'java-runtime-delta', major: 21 } } }
  async ensure(_v: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal) {
    this.ensureCalls++
    if (this.installed) return JAVA
    if (this.failEnsure) throw this.failEnsure
    for (const p of this.progress) onProgress(p)
    if (signal.aborted) throw new LauncherError('CANCELLED')
    this.installed = true
    return JAVA
  }
  async validateCustom() { return JAVA }
  async detect() { return [] }
}

/** Installation whose `install` can be held open and released/aborted by the test. */
export class FakeInstallation implements InstallationService {
  state: Exclude<InstallStatus, 'unknown'> = 'missing'
  installCalls = 0
  failWith: Error | undefined
  gate: Promise<void> | undefined
  progress: InstallProgress[] = [
    { step: 'game', phase: 'libraries', doneBytes: 50, totalBytes: 100, doneFiles: 5, totalFiles: 10 },
    { step: 'game', phase: 'assets', doneBytes: 90, totalBytes: 100, doneFiles: 9, totalFiles: 10 },
  ]
  async status(version?: string) { void version; return this.state }
  async install(_v: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal) {
    this.installCalls++
    for (const p of this.progress) onProgress(p)
    if (this.gate) {
      await Promise.race([this.gate, new Promise<void>((_r, rej) => signal.addEventListener('abort', () => { this.state = 'partial'; rej(new LauncherError('CANCELLED')) }))])
    }
    if (signal.aborted) { this.state = 'partial'; throw new LauncherError('CANCELLED') }
    if (this.failWith) throw this.failWith
    this.state = 'installed'
  }
}

export class FakeHandle implements GameProcessHandle {
  pid = 4242
  kills: string[] = []
  private exited: { code: number | null; signal: string | null } | undefined
  private exits: ((c: number | null, s: string | null) => void)[] = []
  private outs: ((s: 'stdout' | 'stderr', l: string) => void)[] = []
  onOutput(cb: (s: 'stdout' | 'stderr', l: string) => void) { this.outs.push(cb) }
  onExit(cb: (c: number | null, s: string | null) => void) { this.exits.push(cb); if (this.exited) cb(this.exited.code, this.exited.signal) }
  kill(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM') { this.kills.push(signal) }
  say(line: string, stream: 'stdout' | 'stderr' = 'stdout') { for (const cb of this.outs) cb(stream, line) }
  exit(code: number | null, signal: string | null = null) { this.exited = { code, signal }; for (const cb of this.exits) cb(code, signal) }
}

export class FakeLaunch implements LaunchService {
  handle = new FakeHandle()
  startCalls = 0
  requests: Parameters<LaunchService['start']>[0][] = []
  failStart: Error | undefined
  private running = false
  isRunning() { return this.running }
  async start(req: Parameters<LaunchService['start']>[0]) {
    this.startCalls++
    this.requests.push(req)
    if (this.failStart) throw this.failStart
    this.running = true
    this.handle.onExit(() => { this.running = false })
    return this.handle
  }
  async stop() {
    this.handle.kill('SIGTERM')
    this.handle.exit(143)
  }
}

export class FakeDiagnostics implements DiagnosticsService {
  lines: string[] = []
  started: string[] = []
  paths() { return { logsDir: '/logs', launcherLog: '/logs/launcher.log' } }
  startGameLog(v: string) { this.started.push(v) }
  appendGameLine(stream: 'stdout' | 'stderr', line: string) { this.lines.push(`${stream}:${line}`) }
  recentLog() { return this.lines }
  onGameLine(): Unsubscribe { return () => undefined }
  async collect() { return 'report' }
}
