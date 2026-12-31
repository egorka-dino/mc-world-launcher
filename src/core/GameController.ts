import { LauncherError, publicError, toPublicError } from '@shared/errors'
import type { ErrorCode, ErrorParams, PublicError } from '@shared/errors'
import type { Unsubscribe } from '@shared/ipc'
import { INITIAL_GAME_STATE } from '@shared/lifecycle'
import type { GameEvent, GameState, InstallProgress, InstallStatus, RetryAction } from '@shared/lifecycle'
import { DEFAULT_MINECRAFT_PORT, minecraftVersionOf, serverAddress } from '@shared/servers'
import type { JoinTarget, LauncherServer } from '@shared/servers'
import type { JoinMods } from '@shared/friendMods'
import { SEED_WORLD_VERSION, seedWorldSchema } from '@shared/seedWorld'
import type { SeedWorld } from '@shared/seedWorld'
import type { Clock, GameProcessHandle, Logger } from './ports'
import { reduce } from './lifecycle'
import type { ServerWakeResult } from './services/waitForServer'
import { offlineLaunchSession } from './services/SessionService'
import type {
  DiagnosticsService,
  GameController,
  InstallationService,
  JavaService,
  LaunchService,
  SessionService,
  SettingsService,
} from './services/types'

/** Sample params so a forced error renders with realistic copy (DESIGN §8 review). */
const FAKE_ERROR_PARAMS: Partial<Record<ErrorCode, ErrorParams>> = {
  GAME_CRASHED: { code: 1 },
  MOD_FAILED: { name: 'Sodium' },
  JAVA_WRONG_VERSION: { required: 21, found: 17 },
  JAVA_WRONG_ARCH: { arch: 'arm64' },
  SETTINGS_INVALID: { field: 'memoryMb', reason: 'too large' },
}

export interface GameControllerDeps {
  settings: SettingsService
  installation: InstallationService
  java: JavaService
  launch: LaunchService
  session: SessionService
  diagnostics: DiagnosticsService
  logger: Logger
  clock: Clock
  /** Dev only (composition root): the next `primary()` fails with this code. Never set in production builds. */
  fakeError?: ErrorCode | undefined
  /** After a launcher restart: take over the game that the previous run left running (LaunchServiceImpl.recover). */
  recover?: (() => Promise<{ handle: GameProcessHandle; record: { pid: number; startedAt: number } } | null>) | undefined
  /** Redacts technical details of errors before they reach the UI. */
  redact?: ((text: string) => string) | undefined
  /** MC-World servers (item #61): look one up for quick play, and write the list into the game folder's servers.dat. */
  servers?: ServerJoin | undefined
  /** MC-World skins (ARCHITECTURE §16): Fabric + skin mod for the version; returns the version id to start. Setup failures fall back to vanilla (they do not reject). */
  skins?: { prepare(versionId: string, join?: JoinMods): Promise<{ versionId: string; modsFile?: string; modsFolder?: string }> } | undefined
  /** The mods from the catalogs get newer versions. Never rejects: the game starts with what is there. */
  updateMods?: ((versionId: string, onProgress: (fraction: number) => void) => Promise<void>) | undefined
  /** Why the game has not started: `mod` — null when it is not certain whose fault it is; `updated` — the latest update of the mods can be taken back. */
  brokenMod?: { starting(modded: boolean): void; failure(): { mod: string | null; updated: boolean } } | undefined
  resourcePacks?: { prepare(versionId: string): Promise<void> } | undefined
  /** Whether a version can be started or installed (a release in the manifest, or already installed). Server play uses it. */
  versionAvailable?: ((id: string) => Promise<boolean>) | undefined
}

export interface ServerJoin {
  find(id: string): LauncherServer | undefined
  prepareJoin?(server: LauncherServer, signal: AbortSignal): Promise<ServerWakeResult>
  /** servers.dat of the current game folder. A failure is logged and never stops the launch. */
  syncGameDir(): Promise<void>
}

/**
 * The only place lifecycle transitions happen (ARCHITECTURE §4, §5). It feeds events to the pure reducer and performs the
 * side effect that matches the state it lands in. Methods return once the request is accepted; the work continues in the
 * background and every outcome, success or failure, is a state (`settled()` waits for it in tests).
 */
export class GameControllerImpl implements GameController {
  private current: GameState = INITIAL_GAME_STATE
  private readonly listeners = new Set<(s: GameState) => void>()
  private abort: AbortController | null = null
  private driving: Promise<void> | null = null
  private looping = false
  private fakeError: ErrorCode | undefined
  private watched: { version: string; gameDir: string; java: string }
  /** Server of the last play request; kept for "Повторить"/"Играть" after an error, replaced by every new request. */
  private join: JoinTarget | undefined
  private serverName: string | undefined
  /** What this server needs in the game; goes and stays together with `join`. */
  private joinMods: JoinMods | undefined
  /** The version of the latest started game. */
  private launched: string | undefined
  private seedWorld: SeedWorld | undefined
  private wake: AbortController | undefined
  /**
   * A server's version that the current play request starts instead of the selected one. The selected version is never
   * changed for it; kept for "Повторить" after an error, dropped by any other request and when the game ends.
   */
  private playVersion: string | undefined

  constructor(private readonly d: GameControllerDeps) {
    this.fakeError = d.fakeError
    this.watched = this.watchKey()
    d.settings.onChange(() => {
      const next = this.watchKey()
      const changed = next.version !== this.watched.version || next.gameDir !== this.watched.gameDir || next.java !== this.watched.java
      this.watched = next
      if (changed) void this.refresh().catch(() => undefined) // busy states ignore a CHECK
    })
  }

  state(): GameState {
    return this.current
  }

  /** Where the current or the latest game was told to connect. */
  joinTarget(): JoinTarget | undefined {
    return this.join
  }

  /** The server of the current or the latest game, and the version of that game. */
  joined(): { target: JoinTarget | undefined; mods: JoinMods | undefined; version: string | undefined } {
    return { target: this.join, mods: this.joinMods, version: this.launched }
  }

  subscribe(cb: (state: GameState) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  /** Resolves when no background work is pending. */
  async settled(): Promise<void> {
    while (this.looping && this.driving) await this.driving
  }

  /**
   * Call once at start, before the first refresh: if the previous launcher run left a game running, show it as running (so
   * Play is refused and Stop works) instead of offering to start a second copy. Returns whether a game was taken over.
   */
  async adoptRunning(): Promise<boolean> {
    if (this.current.kind !== 'idle' && this.current.kind !== 'error') return false
    const found = await this.d.recover?.().catch(() => null)
    if (!found) return false
    this.commit({ kind: 'running', pid: found.record.pid, startedAt: found.record.startedAt })
    found.handle.onOutput((stream, line) => this.d.diagnostics.appendGameLine(stream, line))
    found.handle.onExit((code) => this.dispatch({ type: 'EXITED', code }))
    return true
  }

  async primary(): Promise<void> {
    this.play(undefined)
  }

  async playSeedWorld(world: SeedWorld): Promise<void> {
    if (!seedWorldSchema.safeParse(world).success || world.version !== SEED_WORLD_VERSION) throw new LauncherError('INVALID_INPUT')
    if (this.isBusy()) throw new LauncherError('ALREADY_RUNNING')
    this.join = undefined
    this.joinMods = undefined
    this.playVersion = undefined
    this.seedWorld = world
    this.accept('PLAY_WORLD')
  }

  async playOnServer(serverId: string): Promise<void> {
    const servers = this.d.servers
    const server = servers?.find(serverId)
    if (!server) throw new LauncherError('INVALID_INPUT', { details: `unknown server ${serverId}` })
    if (this.isBusy()) throw new LauncherError('ALREADY_RUNNING')
    const target = { host: server.address, port: server.port ?? DEFAULT_MINECRAFT_PORT }
    // Looked up while the server wakes; no lookup at all when the server already runs the selected version.
    const version = this.serverVersion(server)
    const session = this.d.session.get()
    const needsLogin = session.accounts?.some((account) => account.id === session.activeAccountId && account.needsLogin && !account.offlineFallback)
    if (!servers?.prepareJoin || session.nickname === null || needsLogin || this.fakeError) {
      const own = await version
      await this.checked()
      this.play(target, own, undefined, server.name)
      return
    }
    const wake = new AbortController()
    this.wake = wake
    let result: ServerWakeResult
    try {
      result = await servers.prepareJoin(server, wake.signal)
      await version
    } finally {
      this.wake = undefined
    }
    if (wake.signal.aborted || (result !== 'online' && result !== 'fallback')) return
    const own = await version
    await this.checked()
    this.play(target, own, undefined, server.name)
  }

  /**
   * Start the game and join `target` (a friend's server through the launcher's local port, or the player's own hosted server).
   * The game runs `version`; the selected version is not changed for it. `mods` — what this server needs, for this game only.
   */
  async playAt(target: JoinTarget, version: string, mods?: JoinMods, serverName?: string): Promise<void> {
    if (this.isBusy()) throw new LauncherError('ALREADY_RUNNING')
    await this.checked()
    if (version === this.d.settings.get().selectedVersion) return this.play(target, undefined, mods, serverName)
    const available = (await this.d.versionAvailable?.(version).catch(() => false)) ?? false
    if (!available) throw new LauncherError('INVALID_INPUT', { details: `version ${version} is not available` })
    this.play(target, version, mods, serverName)
  }

  /** The server's Minecraft version when it differs from the selected one and can be installed; otherwise none (selected). */
  private async serverVersion(server: LauncherServer): Promise<string | undefined> {
    const version = minecraftVersionOf(server.version)
    if (!version || version === this.d.settings.get().selectedVersion || !this.d.versionAvailable) return undefined
    const available = await this.d.versionAvailable(version).catch(() => false)
    if (!available) this.d.logger.warn('server version is not available; starting the selected version', { server: server.id, version })
    return available ? version : undefined
  }

  cancelWake(): void {
    this.wake?.abort()
  }

  private play(target: JoinTarget | undefined, version?: string, mods?: JoinMods, serverName?: string): void {
    if (this.isBusy()) throw new LauncherError('ALREADY_RUNNING')
    this.join = target
    this.serverName = serverName
    this.joinMods = mods ?? (target && { key: serverAddress({ address: target.host, port: target.port }), mods: [] })
    this.playVersion = version
    if (this.fakeError) {
      const code = this.fakeError
      this.fakeError = undefined
      this.dispatch({ type: 'FAIL', error: publicError(code, FAKE_ERROR_PARAMS[code]), retry: 'play' })
      return
    }
    // Ask for the name before downloading a gigabyte: without a nickname there is nothing to play as.
    const session = this.d.session.get()
    const needsLogin = session.accounts?.some((account) => account.id === session.activeAccountId && account.needsLogin && !account.offlineFallback)
    if (needsLogin || session.nickname === null) {
      const code = needsLogin ? 'ACCOUNT_REAUTH_REQUIRED' : session.activeAccountId ? 'ACCOUNT_NICKNAME_REQUIRED' : 'NICKNAME_REQUIRED'
      this.dispatch({ type: 'FAIL', error: publicError(code), retry: 'play' })
      return
    }
    this.accept('PLAY')
  }

  async install(): Promise<void> {
    this.accept('INSTALL', true)
  }

  cancel(): void {
    if (this.current.kind === 'installing') this.abort?.abort()
  }

  async stop(): Promise<void> {
    if (this.current.kind !== 'running') return
    this.dispatch({ type: 'STOP' })
    await this.d.launch.stop()
  }

  async retry(): Promise<void> {
    this.accept('RETRY')
  }

  async refresh(): Promise<void> {
    this.accept('CHECK', true)
  }

  // --- internals -------------------------------------------------------------------------------------------------

  private watchKey(): { version: string; gameDir: string; java: string } {
    const s = this.d.settings.get()
    return { version: s.selectedVersion, gameDir: s.gameDir, java: JSON.stringify(s.java) }
  }

  private isBusy(): boolean {
    return this.wake !== undefined || ['installing', 'launching', 'running', 'stopping'].includes(this.current.kind) ||
      (this.current.kind === 'checking' && this.current.thenPlay)
  }

  /**
   * The end of a check that is under way. The player pressed Play long ago, before the download of the server's mods, and a check starts by
   * itself when the window gets the focus: without waiting the game would not start and nothing would tell why.
   */
  private checked(): Promise<void> {
    if (this.current.kind !== 'checking') return Promise.resolve()
    return new Promise((resolve) => {
      const off = this.subscribe((state) => {
        if (state.kind === 'checking') return
        off()
        resolve()
      })
    })
  }

  /** Feed a user request to the reducer; a rejection (busy) throws ALREADY_RUNNING, the state stays as it is. */
  private accept(type: 'PLAY' | 'PLAY_WORLD' | 'INSTALL' | 'RETRY' | 'CHECK', selected = false): void {
    if (this.wake) {
      if (type === 'CHECK') return
      throw new LauncherError('ALREADY_RUNNING')
    }
    const t = reduce(this.current, { type })
    if (t.effect?.type === 'REJECTED') throw new LauncherError(t.effect.code)
    // A check or install of its own is about the selected version again.
    if (selected && t.state !== this.current) this.playVersion = undefined
    this.commit(t.state)
    this.kick()
  }

  private dispatch(event: GameEvent): void {
    const t = reduce(this.current, event)
    if (t.effect?.type === 'IGNORED') this.d.logger.info('lifecycle event ignored', { event: event.type, state: this.current.kind })
    this.commit(t.state)
    this.kick()
  }

  private commit(next: GameState): void {
    if (next === this.current) return
    const state = this.seedWorld
      ? { ...next, seedWorld: true as const }
      : this.playVersion
        ? { ...next, serverVersion: this.playVersion }
        : next
    this.current = state
    for (const cb of [...this.listeners]) cb(state)
  }

  private kick(): void {
    if (this.looping) return // the running loop re-reads the state on its next iteration
    this.looping = true
    this.driving = this.loop()
  }

  private async loop(): Promise<void> {
    try {
      for (;;) {
        const s = this.current
        try {
          if (s.kind === 'checking') await this.doCheck()
          else if (s.kind === 'installing') await this.doInstall(s.thenPlay)
          else if (s.kind === 'launching') await this.doLaunch()
          else return
        } catch (e) {
          // Defensive: the do* methods turn failures into FAIL events themselves.
          this.fail(e, 'play')
        }
        if (this.current === s) return // nothing moved: do not spin
      }
    } finally {
      // Synchronously at the return, so a request made in the same tick starts a fresh loop (no lost wake-up).
      this.looping = false
    }
  }

  private fail(e: unknown, retry: RetryAction | null): void {
    if (this.seedWorld) {
      retry = null
      this.seedWorld = undefined
    }
    const error: PublicError = toPublicError(e, undefined, this.d.redact)
    this.d.logger.error('lifecycle failure', { code: error.code, retry, details: error.details })
    this.dispatch({ type: 'FAIL', error, retry })
  }

  /**
   * Status of the selected version. Game files complete but no usable Java yet counts as `partial` (Java is part of the
   * install). The result is only used if version, game folder and Java preference did not change while diagnosing;
   * otherwise it describes the wrong installation and the check runs again.
   */
  private async doCheck(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const state = this.current
      const world = this.seedWorld
      const before = JSON.stringify(this.watchKey())
      try {
        const id = this.versionId()
        let status: InstallStatus = await this.d.installation.status(id)
        if (state !== this.current) return // an explicit world launch replaced a normal background check
        if (status === 'installed') {
          const java = await this.d.java.resolve(id).catch(() => null)
          // A broken custom Java is not an install problem: it is reported when launching, with its own message.
          if (java && 'missing' in java) status = 'partial'
        }
        if (state !== this.current) return
        if (JSON.stringify(this.watchKey()) !== before && attempt < 5) continue // stale: settings changed meanwhile
        if (world && state.kind === 'checking' && state.verify && status !== 'installed') throw new LauncherError('INSTALL_INCOMPLETE')
        this.dispatch({ type: 'CHECKED', status })
      } catch (e) {
        if (state !== this.current) return
        if (JSON.stringify(this.watchKey()) !== before && attempt < 5) continue
        this.fail(e, 'check')
      }
      return
    }
  }

  private async doInstall(thenPlay: boolean): Promise<void> {
    const id = this.versionId()
    const ac = (this.abort = new AbortController())
    const onProgress = (progress: InstallProgress): void => this.dispatch({ type: 'PROGRESS', progress })
    try {
      await this.d.java.ensure(id, onProgress, ac.signal)
      await this.d.installation.install(id, onProgress, ac.signal)
      // XMCL can finish successfully when the abort arrives after the last file: the user's cancel still wins and must
      // never turn into an automatic launch.
      if (ac.signal.aborted) this.cancelInstall()
      else this.dispatch({ type: 'INSTALLED' })
    } catch (e) {
      if (ac.signal.aborted || toPublicError(e).code === 'CANCELLED') this.cancelInstall()
      else this.fail(e, thenPlay ? 'play' : 'install')
    } finally {
      this.abort = null
    }
  }

  /** The version the current work is about: a seed world's, a server's, or the selected one. */
  private versionId(): string {
    return this.seedWorld?.version ?? this.playVersion ?? this.d.settings.get().selectedVersion
  }

  private cancelInstall(): void {
    this.seedWorld = undefined
    this.playVersion = undefined
    this.dispatch({ type: 'CANCEL' })
  }

  private async updateMods(id: string): Promise<void> {
    let shown = -1
    await this.d.updateMods?.(id, (fraction) => {
      const percent = Math.floor(fraction * 100)
      if (percent === shown) return
      shown = percent
      this.dispatch({ type: 'PREPARING', progress: percent / 100 })
    })
    if (shown >= 0) this.dispatch({ type: 'PREPARING', progress: null })
  }

  private async doLaunch(): Promise<void> {
    const world = this.seedWorld
    const id = this.versionId()
    const own = this.playVersion
    try {
      // The state may be minutes old (files moved or deleted since the last check): verify right before starting.
      if ((await this.d.installation.status(id)) !== 'installed') throw new LauncherError('INSTALL_INCOMPLETE')
      const java = await this.d.java.ensure(id, () => undefined, new AbortController().signal)
      if (!world && this.d.servers) await this.d.servers.syncGameDir().catch((e: unknown) => this.d.logger.warn('could not update servers.dat', { error: e instanceof Error ? e.message : String(e) }))
      const session = world ? offlineLaunchSession('Player') : await this.d.session.launchSession()
      if (!world && !this.joinMods?.updated) await this.updateMods(id)
      const profile = !world && this.d.skins ? await this.d.skins.prepare(id, this.joinMods) : { versionId: id }
      await this.d.resourcePacks?.prepare(id).catch((error: unknown) =>
        this.d.logger.warn('could not apply MC World resource pack', { error: error instanceof Error ? error.message : String(error) }))
      this.d.diagnostics.startGameLog(id)
      this.launched = id
      this.d.brokenMod?.starting(!world)
      const server = this.join
      const handle = await this.d.launch.start({
        versionId: profile.versionId, playtimeVersion: id, java, session, server,
        ...(server && this.serverName ? { serverName: this.serverName } : {}),
        ...(world ? { seedWorld: world } : {}),
        ...(profile.modsFile ? { fabricModsFile: profile.modsFile } : {}),
        ...(profile.modsFolder ? { fabricModsFolder: profile.modsFolder } : {}),
      })
      if (server) this.d.logger.info('joining a server on start', { server: `${server.host}:${server.port}` })
      this.dispatch({ type: 'STARTED', pid: handle.pid, startedAt: this.d.clock.now() })
      // Registered after STARTED: both handles buffer, so nothing that happened in between is lost.
      handle.onOutput((stream, line) => this.d.diagnostics.appendGameLine(stream, line))
      handle.onExit((code, signal) => {
        this.d.logger.info('game process ended', { code, signal })
        const { mod = null, updated = false } = world || code === 0 ? {} : this.d.brokenMod?.failure() ?? {}
        this.dispatch(world ? { type: 'EXITED', code, retryable: false } : { type: 'EXITED', code, ...(mod ? { mod } : {}), ...(updated ? { updated: true as const } : {}) })
        this.seedWorld = undefined
        // A server's own version ran: back to the selected version's real install status.
        if (own && this.playVersion === own && this.current.kind === 'idle') this.playVersion = undefined
        if ((world || own) && this.current.kind === 'idle') void this.refresh()
      })
    } catch (e) {
      this.fail(e, 'play')
    }
  }
}
