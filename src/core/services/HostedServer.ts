import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LauncherError, toPublicError } from '@shared/errors'
import type { PublicError } from '@shared/errors'
import type { HostedConfig, HostedFeature, HostedStatus } from '@shared/friends'
import { isOperator, operatorNames, readOperators } from './Operators'
import { PLAYER_RE } from '@shared/linkActions'
import { ServerConsole } from './ServerConsole'
import type { ResolvedJava } from '@shared/java'
import type { Logger } from '../ports'

/** A running server JVM. */
export interface ServerProcess {
  pid: number
  write(text: string): void
  onLine(cb: (stream: 'stdout' | 'stderr', line: string) => void): void
  onExit(cb: (code: number | null, signal: string | null) => void): void
  kill(signal: 'SIGTERM' | 'SIGKILL'): void
}

export interface HostedServerDeps {
  /** The Java for this Minecraft version, installed by the launcher when missing (the same runtime the game uses). */
  ensureJava(versionId: string, signal: AbortSignal): Promise<ResolvedJava>
  /** Downloads and verifies the server JAR(s) into `dir`; returns the JAR file name to run. `running` — the server works, so what it holds open waits for the start. */
  ensureJar(dir: string, config: HostedConfig, features: readonly HostedFeature[], onProgress: (fraction: number) => void, signal: AbortSignal, running?: boolean): Promise<string>
  spawn(javaPath: string, args: string[], cwd: string): ServerProcess
  /** A free TCP port on 127.0.0.1. */
  freePort(): Promise<number>
  memoryMb: () => number
  logger: Logger
  /** How long `stop` waits for the world to save before killing the process. */
  stopTimeoutMs?: number
  /** How long an answer of the server to one command may take. */
  commandTimeoutMs?: number
  /** How long the first start may take (world generation) before giving up. */
  startTimeoutMs?: number
}

export interface HostedServerSnapshot {
  status: HostedStatus
  port: number | null
  progress?: number | undefined
  error?: PublicError | undefined
  /** Who plays now, by the server's own log. */
  players: string[]
  /** The nicknames in ops.json. */
  operators: string[]
}

const READY = /\]: Done \([\d.,]+s\)!|^Done \([\d.,]+s\)!/
const LOG_LINES = 500
/** Paper waits half a minute before it changes a Vanilla world, so that its owner can make a copy. The launcher has made one (MobSupport.ts). */
const NO_DELAY = '-Dpaper.disableMigrationDelay=true'

/** Keys the launcher always controls, whatever is in the file: the server is reachable only through the launcher. */
export function managedProperties(port: number): Record<string, string> {
  return {
    'server-ip': '127.0.0.1',
    'server-port': String(port),
    'online-mode': 'false',
    'enforce-secure-profile': 'false',
    'enable-rcon': 'false',
    'enable-query': 'false',
    'enable-status': 'true',
    'prevent-proxy-connections': 'false',
    // Newer servers start with a whitelist; who may join is decided by the launcher (ticket + Login Start name check).
    'white-list': 'false',
    'enforce-whitelist': 'false',
  }
}

export function configProperties(name: string, c: HostedConfig): Record<string, string> {
  return {
    motd: name.replace(/[\r\n]/g, ' ').slice(0, 59),
    gamemode: c.gameMode,
    difficulty: c.difficulty,
    pvp: String(c.pvp),
    'max-players': String(c.maxPlayers),
    'spawn-protection': '0',
  }
}

export function parseProperties(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('!')) continue
    const at = line.search(/[=:]/)
    if (at <= 0) continue
    out.set(line.slice(0, at).trim(), line.slice(at + 1).trim())
  }
  return out
}

/** The folder of the world, only when its name is a plain folder name. */
export function levelName(props: Map<string, string>): string {
  const name = props.get('level-name') ?? 'world'
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N} ._-]{0,63}$/u.test(name) || name.endsWith('.')) throw new LauncherError('INVALID_INPUT', { details: 'the world folder name in server.properties is not a plain name' })
  return name
}

const serializeProperties = (props: Map<string, string>): string =>
  `#Minecraft server properties (managed by MC World Launcher)\n${[...props].map(([k, v]) => `${k}=${v.replace(/[\r\n]/g, ' ')}`).join('\n')}\n`

/**
 * One Minecraft server process on this computer (experimental friends servers). Bound to 127.0.0.1 only; friends reach it
 * through the launcher's WebRTC pipe. Stopped gracefully with `stop` on stdin so the world is saved.
 */
export class HostedServerController {
  private proc: ServerProcess | null = null
  private snapshot: HostedServerSnapshot = { status: 'stopped', port: null, players: [], operators: [] }
  /** The folder of the server that runs or ran last. */
  private dir: string | null = null
  /** Commands to the running server and their answers. */
  readonly console: ServerConsole
  private readonly listeners = new Set<(s: HostedServerSnapshot) => void>()
  private readonly lines: string[] = []
  private abort: AbortController | null = null
  private exited: Promise<void> = Promise.resolve()
  /** The end of the latest start, good or bad. */
  private settled: Promise<void> = Promise.resolve()

  constructor(private readonly d: HostedServerDeps) {
    this.console = new ServerConsole({
      write: (line) => {
        if (this.snapshot.status !== 'running' || !this.proc) return false
        this.proc.write(`${line}\n`)
        return true
      },
      onPlayers: (players) => this.set({ ...this.snapshot, players }),
      onOperators: () => void this.readOperators(),
      timeoutMs: d.commandTimeoutMs,
    })
  }

  state(): HostedServerSnapshot {
    return this.snapshot
  }

  log(): string[] {
    return [...this.lines]
  }

  onChange(cb: (s: HostedServerSnapshot) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  isActive(): boolean {
    return this.snapshot.status === 'preparing' || this.snapshot.status === 'starting' || this.snapshot.status === 'running' || this.snapshot.status === 'stopping'
  }

  /** The server that has failed is not the one that is here now. */
  forgetError(): void {
    if (this.snapshot.status === 'error') this.set({ status: 'stopped', port: null })
  }

  private set(patch: Omit<HostedServerSnapshot, 'players' | 'operators'> & Partial<Pick<HostedServerSnapshot, 'players' | 'operators'>>): void {
    const running = patch.status === 'running'
    const next = { ...patch, players: running ? patch.players ?? [] : [], operators: running ? patch.operators ?? [] : [] }
    this.snapshot = next
    for (const cb of [...this.listeners]) cb(next)
  }

  private async readOperators(): Promise<void> {
    const dir = this.dir
    const names = dir ? operatorNames((await readOperators(dir)) ?? []) : []
    if (dir === this.dir && this.snapshot.status === 'running' && names.join() !== this.snapshot.operators.join()) this.set({ ...this.snapshot, operators: names })
  }

  /**
   * Gives or takes the rights of an operator in the running server; false — it did not happen, by the server's own ops.json.
   * Only who plays now can get them: the server may take another nickname for a Minecraft account (Operators.ts).
   */
  async setOperator(nickname: string, on: boolean): Promise<boolean> {
    // The nickname becomes a part of a console line.
    if (!PLAYER_RE.test(nickname)) throw new LauncherError('INVALID_INPUT', { details: 'not a nickname' })
    const dir = this.dir
    if (!dir || this.snapshot.status !== 'running' || (on && !this.snapshot.players.includes(nickname))) return false
    await this.console.run(`${on ? 'op' : 'deop'} ${nickname}`)
    const list = await readOperators(dir)
    await this.readOperators()
    return list !== null && isOperator(list, nickname) === on
  }

  private push(line: string): void {
    this.lines.push(line)
    if (this.lines.length > LOG_LINES) this.lines.splice(0, this.lines.length - LOG_LINES)
  }

  /** First creation: the EULA line (the player accepted it in the dialog) and the settings. The world is generated on first start. */
  async create(dir: string, name: string, config: HostedConfig): Promise<void> {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'eula.txt'), `# Accepted by the player in MC World Launcher (https://aka.ms/MinecraftEULA)\neula=true\n`)
    await this.writeProperties(dir, { ...configProperties(name, config), ...managedProperties(25565) })
  }

  async updateConfig(dir: string, name: string, config: HostedConfig): Promise<void> {
    await this.writeProperties(dir, configProperties(name, config))
  }

  async properties(dir: string): Promise<Map<string, string>> {
    return parseProperties(await readFile(join(dir, 'server.properties'), 'utf8').catch(() => ''))
  }

  async writeProperties(dir: string, patch: Record<string, string>): Promise<void> {
    const file = join(dir, 'server.properties')
    const props = await this.properties(dir)
    for (const [k, v] of Object.entries(patch)) props.set(k, v)
    await writeFile(file, serializeProperties(props))
  }

  /** Java and the files of the server, without a start. A working server does not notice. */
  async prepare(dir: string, config: HostedConfig, features: readonly HostedFeature[], onProgress: (fraction: number) => void, signal: AbortSignal): Promise<void> {
    await this.d.ensureJava(config.version, signal)
    await this.d.ensureJar(dir, config, features, onProgress, signal, this.dir === dir && this.isActive())
  }

  /** Resolves with the port once the server prints "Done"; rejects (and the state is `error`) when it cannot start. `first` — what the files of the server need before it. */
  async start(dir: string, config: HostedConfig, features: readonly HostedFeature[] = [], spawned?: (pid: number) => void, first?: (onProgress: (fraction: number) => void, signal: AbortSignal) => Promise<void>): Promise<number> {
    if (this.isActive()) throw new LauncherError('ALREADY_RUNNING')
    const abort = new AbortController()
    this.abort = abort
    let settle!: () => void
    this.settled = new Promise((r) => (settle = r))
    this.lines.length = 0
    this.dir = dir
    this.set({ status: 'preparing', port: null, progress: 0 })
    try {
      const onProgress = (progress: number) => {
        if (this.snapshot.status === 'preparing') this.set({ status: 'preparing', port: null, progress })
      }
      await first?.(onProgress, abort.signal)
      const java = await this.d.ensureJava(config.version, abort.signal)
      const jar = await this.d.ensureJar(dir, config, features, onProgress, abort.signal)
      const port = await this.d.freePort()
      await this.writeProperties(dir, managedProperties(port))
      // The last look before the process: after this line `stop` finds it.
      if (abort.signal.aborted) throw new LauncherError('CANCELLED')
      const mem = this.d.memoryMb()
      const args = [`-Xms${Math.min(1024, mem)}M`, `-Xmx${mem}M`, ...(features.includes('mobs') ? [NO_DELAY] : []), '-jar', jar, 'nogui']
      this.d.logger.info('hosted server starting', { version: config.version, type: config.type, features, port, memoryMb: mem, java: java.version })
      this.console.closed()
      this.set({ status: 'starting', port })
      return await this.run(java.path, args, dir, port, abort.signal, spawned)
    } catch (e) {
      const error = toPublicError(e)
      this.proc = null
      this.set(error.code === 'CANCELLED' ? { status: 'stopped', port: null } : { status: 'error', port: null, error })
      if (error.code !== 'CANCELLED') this.d.logger.warn('hosted server failed to start', { code: error.code, details: error.details })
      throw e
    } finally {
      if (this.abort === abort) this.abort = null
      settle()
    }
  }

  private run(javaPath: string, args: string[], dir: string, port: number, signal: AbortSignal, spawned?: (pid: number) => void): Promise<number> {
    const proc = this.d.spawn(javaPath, args, dir)
    this.proc = proc
    spawned?.(proc.pid)
    let resolveExit!: () => void
    this.exited = new Promise((r) => (resolveExit = r))
    return new Promise<number>((resolve, reject) => {
      let ready = false
      const timer = setTimeout(() => {
        if (ready) return
        reject(new LauncherError('LAUNCH_FAILED', { details: 'the server did not finish starting in time' }))
        proc.kill('SIGKILL')
      }, this.d.startTimeoutMs ?? 5 * 60_000)
      signal.addEventListener('abort', () => {
        if (!ready) proc.write('stop\n')
      })
      proc.onLine((_stream, line) => {
        this.push(line)
        if (ready) this.console.line(line)
        if (!ready && !signal.aborted && READY.test(line)) {
          ready = true
          clearTimeout(timer)
          this.d.logger.info('hosted server ready', { port })
          this.set({ status: 'running', port })
          void this.readOperators()
          resolve(port)
        }
      })
      proc.onExit((code, sig) => {
        clearTimeout(timer)
        if (this.proc === proc) this.proc = null
        this.console.closed()
        resolveExit()
        this.d.logger.info('hosted server exited', { code, signal: sig })
        if (!ready) {
          const tail = this.lines.slice(-5).join(' | ')
          reject(signal.aborted ? new LauncherError('CANCELLED') : new LauncherError('LAUNCH_FAILED', { details: `server exited with ${code ?? sig} before it was ready: ${tail}` }))
          return
        }
        if (this.snapshot.status === 'stopping') this.set({ status: 'stopped', port: null })
        else this.set({ status: 'error', port: null, error: toPublicError(new LauncherError('GAME_CRASHED', { params: { code: code ?? -1 }, details: this.lines.slice(-5).join(' | ') })) })
      })
    })
  }

  /** Saves the world (`stop` on stdin) and waits for the process to end; kills it after the timeout. A start in progress is called off. */
  async stop(): Promise<void> {
    const starting = this.abort
    if (starting) starting.abort()
    else if (!this.proc) return
    else {
      this.set({ ...this.snapshot, status: 'stopping' })
      this.proc.write('stop\n')
    }
    const timer = setTimeout(() => {
      if (!this.proc) return
      this.d.logger.warn('hosted server did not stop in time; killing it')
      this.proc.kill('SIGKILL')
    }, this.d.stopTimeoutMs ?? 60_000)
    try {
      await (starting ? this.settled : this.exited)
    } finally {
      clearTimeout(timer)
    }
  }
}
