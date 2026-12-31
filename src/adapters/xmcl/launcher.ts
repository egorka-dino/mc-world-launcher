import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { Version, launch } from '@xmcl/core'
import type { LaunchOption, ResolvedVersion } from '@xmcl/core'
import { PLAYTIME_PROCESS_TAG } from '@core/services/Playtime'
import { LauncherError } from '@shared/errors'
import type { GameProcessHandle, GameProcessLauncher, LaunchRequest, Logger } from '@core/ports'
import type { LauncherJoins } from '../servers/launcherJoins'
import { GameLogLineParser } from './gameLog'
import { prepareSeedWorld } from '../minecraft/seedWorld'

export const LAUNCHER_NAME = 'mc-world-launcher'
export const LAUNCHER_BRAND = 'MC World'

/**
 * Whether a version understands `--quickPlayMultiplayer` (1.20+): its version JSON declares the `is_quick_play_multiplayer`
 * feature, exactly what the official launcher checks. Older versions get `--server`/`--port` instead.
 */
export function supportsQuickPlay(version: Pick<ResolvedVersion, 'arguments'>): boolean {
  return JSON.stringify(version.arguments.game).includes('is_quick_play_multiplayer')
}

/** Pure: the XMCL launch options for a request (ARCHITECTURE §6.5). `version` is the resolved version when a server is joined. */
export function buildLaunchOptions(req: LaunchRequest, platform: string = process.platform, version: string | ResolvedVersion = req.versionId): LaunchOption {
  const join =
    req.server === undefined
      ? {}
      : typeof version !== 'string' && !supportsQuickPlay(version)
        ? { server: { ip: req.server.host, port: req.server.port } }
        : { quickPlayMultiplayer: `${req.server.host}:${req.server.port}` }
  return {
    ...join,
    gamePath: req.gameDir,
    resourcePath: req.gameDir,
    version,
    javaPath: req.javaPath,
    minMemory: Math.min(1024, req.memoryMb),
    maxMemory: req.memoryMb,
    gameProfile: { name: req.session.name, id: req.session.uuid },
    accessToken: req.session.accessToken,
    userType: req.session.userType,
    launcherName: LAUNCHER_NAME,
    launcherBrand: LAUNCHER_BRAND,
    ...(req.playtimeId || req.fabricModsFile ? {
      extraJVMArgs: [
        ...(req.playtimeId ? [PLAYTIME_PROCESS_TAG + req.playtimeId] : []),
        ...(req.fabricModsFile ? [`-Dfabric.addMods=@${req.fabricModsFile}`, ...(req.fabricModsFolder ? [`-Dfabric.modsFolder=${req.fabricModsFolder}`] : [])] : []),
      ],
    } : {}),
    // On Windows a non-detached child belongs to a job that ends when the launcher exits.
    extraExecOption: { detached: platform === 'win32', windowsHide: true },
  }
}

/**
 * Wrap a spawned child as a GameProcessHandle: waits for the `spawn` event (a missing binary rejects with
 * LAUNCH_FAILED), splits stdout/stderr into lines (partial chunks, `\r\n`) and assembles the game's log4j XML events.
 */
export function attachGameProcess(child: ChildProcess): Promise<GameProcessHandle> {
  let processExited = false
  const processExits: (() => void)[] = []
  child.once('exit', () => {
    processExited = true
    for (const cb of processExits.splice(0)) cb()
  })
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
        onProcessExit(cb) {
          if (processExited) cb()
          else processExits.push(cb)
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

const SAFE_JVM = [/^-Xm[sx]\d+[KMGkmg]?$/, /^-XX:/, /^-XstartOnFirstThread$/, /^-Xdock:name=/, /^-Dminecraft\.launcher\./]
const SAFE_GAME_ARGS = new Set(['--username', '--version', '--gameDir', '--assetsDir', '--assetIndex', '--uuid', '--userType', '--versionType', '--quickPlayMultiplayer', '--quickPlaySingleplayer', '--server', '--port'])

/**
 * What goes into the launcher log about a started game: an allow-list (Java, memory and GC flags, main class and the harmless game
 * arguments). The full command line is never logged: it contains the classpath and credentials-shaped arguments
 * (`--accessToken`, `--clientId`, `--xuid`), and redaction alone is a second line of defence, not the first.
 */
export function summarizeLaunchCommand(spawnargs: readonly string[]): string {
  const firstGameArg = spawnargs.findIndex((a, i) => i > 0 && a.startsWith('--'))
  const gameStart = firstGameArg === -1 ? spawnargs.length : firstGameArg
  const mainClass = gameStart > 1 ? spawnargs[gameStart - 1] : undefined
  const jvm = spawnargs.slice(1, Math.max(1, gameStart - 1)).filter((a) => SAFE_JVM.some((re) => re.test(a)))
  const game: string[] = []
  for (let i = gameStart; i < spawnargs.length; i++) {
    const a = spawnargs[i]!
    if (!a.startsWith('--')) continue
    game.push(SAFE_GAME_ARGS.has(a) ? `${a} ${spawnargs[i + 1] ?? ''}` : `${a} <omitted>`)
  }
  return [spawnargs[0] ?? '', ...jvm, mainClass ?? '', ...game].filter(Boolean).join(' ')
}

export class XmclGameLauncher implements GameProcessLauncher {
  /** `redact` is applied to the command line before it is logged (it contains the access token). */
  constructor(private readonly deps: { logger: Logger; redact: (text: string) => string; joins?: LauncherJoins }) {}

  async start(req: LaunchRequest): Promise<GameProcessHandle> {
    let options: LaunchOption
    if (req.seedWorld) {
      const version = await Version.parse(req.gameDir, req.versionId).catch((cause: unknown) => {
        throw new LauncherError('INSTALL_INCOMPLETE', { cause })
      })
      if (req.server || req.versionId !== req.seedWorld.version || version.id !== req.seedWorld.version ||
          version.inheritances.length !== 1 || !JSON.stringify(version.arguments.game).includes('is_quick_play_singleplayer')) {
        throw new LauncherError('INSTALL_INCOMPLETE', { details: 'Expected the exact vanilla release with singleplayer Quick Play' })
      }
      const worldId = await prepareSeedWorld(req.gameDir, req.seedWorld)
      options = { ...buildLaunchOptions(req, process.platform, version), quickPlaySingleplayer: worldId }
    } else {
      // Joining a server needs to know which argument the version understands; otherwise XMCL resolves the version itself.
      options = buildLaunchOptions(req, process.platform, req.server ? await Version.parse(req.gameDir, req.versionId).catch((cause: unknown) => {
        throw new LauncherError('LAUNCH_FAILED', { cause })
      }) : req.versionId)
    }
    const version = this.deps.joins && (typeof options.version === 'string'
      ? await Version.parse(req.gameDir, options.version).catch(() => undefined)
      : options.version)
    const joins = version && supportsQuickPlay(version)
      ? await this.deps.joins?.prepare(req.session.name).catch(() => undefined)
      : undefined
    if (joins && version) options = { ...options, version, extraMCArgs: [...(options.extraMCArgs ?? []), '--quickPlayPath', joins.path] }
    try {
      const child = await launch(options)
      this.deps.logger.info('game process spawned', { pid: child.pid, command: this.deps.redact(summarizeLaunchCommand(child.spawnargs)) })
      const handle = await attachGameProcess(child)
      joins?.watch(handle)
      return handle
    } catch (e) {
      void joins?.dispose()
      if (e instanceof LauncherError) throw e
      throw new LauncherError('LAUNCH_FAILED', { cause: e, details: e instanceof Error ? e.message : String(e) })
    }
  }
}
