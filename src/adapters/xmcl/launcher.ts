import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { launch } from '@xmcl/core'
import type { LaunchOption } from '@xmcl/core'
import { LauncherError } from '@shared/errors'
import type { GameProcessHandle, GameProcessLauncher, LaunchRequest, Logger } from '@core/ports'
import { GameLogLineParser } from './gameLog'

export const LAUNCHER_NAME = 'mc-world-launcher'
export const LAUNCHER_BRAND = 'MC World'

/** Pure: the XMCL launch options for a request (ARCHITECTURE §6.5). */
export function buildLaunchOptions(req: LaunchRequest): LaunchOption {
  return {
    gamePath: req.gameDir,
    resourcePath: req.gameDir,
    version: req.versionId,
    javaPath: req.javaPath,
    minMemory: Math.min(1024, req.memoryMb),
    maxMemory: req.memoryMb,
    gameProfile: { name: req.session.name, id: req.session.uuid },
    accessToken: req.session.accessToken,
    userType: req.session.userType,
    launcherName: LAUNCHER_NAME,
    launcherBrand: LAUNCHER_BRAND,
    extraExecOption: { detached: false },
  }
}

/**
 * Wrap a spawned child as a GameProcessHandle: waits for the `spawn` event (a missing binary rejects with
 * LAUNCH_FAILED), splits stdout/stderr into lines (partial chunks, `\r\n`) and assembles the game's log4j XML events.
 */
export function attachGameProcess(child: ChildProcess): Promise<GameProcessHandle> {
  const outputs: ((stream: 'stdout' | 'stderr', line: string) => void)[] = []
  const exits: ((code: number | null, signal: string | null) => void)[] = []
  const buffered: { stream: 'stdout' | 'stderr'; line: string }[] = []
  let exited: { code: number | null; signal: string | null } | undefined

  const emitLine = (stream: 'stdout' | 'stderr') => (line: string): void => {
    if (outputs.length === 0) buffered.push({ stream, line })
    else for (const cb of outputs) cb(stream, line)
  }
  const parsers = { stdout: new GameLogLineParser(emitLine('stdout')), stderr: new GameLogLineParser(emitLine('stderr')) }
  child.stdout?.setEncoding('utf8').on('data', (d: string) => parsers.stdout.push(d))
  child.stderr?.setEncoding('utf8').on('data', (d: string) => parsers.stderr.push(d))
  child.on('close', (code, signal) => {
    parsers.stdout.end()
    parsers.stderr.end()
    exited = { code, signal }
    for (const cb of exits) cb(code, signal)
  })

  return new Promise<GameProcessHandle>((resolve, reject) => {
    child.once('error', (e) => reject(new LauncherError('LAUNCH_FAILED', { cause: e, details: e.message })))
    child.once('spawn', () => {
      child.removeAllListeners('error')
      child.on('error', () => undefined) // after spawn, failures surface through `close`
      resolve({
        pid: child.pid ?? -1,
        onOutput(cb) {
          outputs.push(cb)
          for (const b of buffered.splice(0)) cb(b.stream, b.line) // lines that arrived before the first listener
        },
        onExit(cb) {
          exits.push(cb)
          if (exited) cb(exited.code, exited.signal)
        },
        kill(signal = 'SIGTERM') {
          child.kill(signal)
        },
      })
    })
  })
}

/** Spawn an arbitrary command as a game process (used by tests and by `XmclGameLauncher`). */
export function spawnGameProcess(command: string, args: string[], cwd?: string): Promise<GameProcessHandle> {
  return attachGameProcess(spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }))
}

export class XmclGameLauncher implements GameProcessLauncher {
  /** `redact` is applied to the command line before it is logged (it contains the access token). */
  constructor(private readonly deps: { logger: Logger; redact: (text: string) => string }) {}

  async start(req: LaunchRequest): Promise<GameProcessHandle> {
    let child: ChildProcess
    try {
      child = await launch(buildLaunchOptions(req))
    } catch (e) {
      throw new LauncherError('LAUNCH_FAILED', { cause: e, details: e instanceof Error ? e.message : String(e) })
    }
    this.deps.logger.info('game process spawned', { pid: child.pid, command: this.deps.redact(child.spawnargs.join(' ')) })
    return attachGameProcess(child)
  }
}
