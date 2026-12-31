/**
 * Service interfaces (ARCHITECTURE §4). FROZEN after S02: S03-S15 code against these.
 *
 * Naming: the interface has the plain name (`SettingsService`); its implementation is a class named
 * `<Name>Impl` in `src/core/services/<Name>.ts` (e.g. `SettingsServiceImpl`). Services take their ports in the
 * constructor and never call each other except through GameController.
 */
import type { GameProcessHandle } from '../ports'
import type { JavaProbe, JavaRequirement, ResolvedJava } from '@shared/java'
import type { GameState, InstallProgress, InstallStatus } from '@shared/lifecycle'
import type { LaunchSession, Profile, SessionSummary } from '@shared/session'
import type { Settings, SettingsLimits, SettingsPatch } from '@shared/settings'
import type { MinecraftVersionMeta, VersionList } from '@shared/versions'
import type { Unsubscribe } from '@shared/ipc'
import type { JoinTarget, LauncherServer, ServerListState } from '@shared/servers'
import type { SeedWorld } from '@shared/seedWorld'

export interface SettingsService {
  get(): Settings
  /** Merges the patch, validates the whole result (S02 schema + machine memory limits) and persists it. Throws SETTINGS_INVALID (nothing written) or GAME_DIR_FORBIDDEN. */
  update(patch: SettingsPatch): Settings
  limits(): SettingsLimits
  /** Subscribe to successful updates. */
  onChange(cb: (settings: Settings) => void): Unsubscribe
}

export interface ProfileService {
  get(): Profile
  /** Validates `/^[A-Za-z0-9_]{3,16}$/` (NICKNAME_INVALID) and persists inside settings. */
  setUsername(name: string): Profile
}

export interface VersionService {
  list(opts: { includeUnverified: boolean }): Promise<VersionList>
  /** Manifest entry (url + sha1) for the installer. Throws MANIFEST_UNAVAILABLE when unknown/unavailable. */
  getMeta(id: string): Promise<MinecraftVersionMeta>
}

export type JavaResolution = { found: ResolvedJava } | { missing: JavaRequirement }

export interface JavaService {
  requirement(versionId: string): Promise<JavaRequirement>
  resolve(versionId: string): Promise<JavaResolution>
  /** Installs the managed runtime if needed; returns the Java to launch with. */
  ensure(versionId: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<ResolvedJava>
  /** Throws JAVA_INVALID / JAVA_WRONG_VERSION / JAVA_WRONG_ARCH. */
  validateCustom(path: string): Promise<JavaProbe>
  detect(): Promise<JavaProbe[]>
}

export interface InstallationService {
  status(versionId: string): Promise<Exclude<InstallStatus, 'unknown'>>
  /** Throws CANCELLED on abort, CHECKSUM_MISMATCH / DOWNLOAD_FAILED / NETWORK_OFFLINE / DISK_FULL ... on failure. */
  install(versionId: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<void>
}

export interface LaunchService {
  /** Throws ALREADY_RUNNING when a game process is alive, LAUNCH_FAILED when it cannot start. */
  start(req: { versionId: string; playtimeVersion?: string; serverName?: string; java: ResolvedJava; session: LaunchSession; server?: JoinTarget | undefined; seedWorld?: SeedWorld; fabricModsFile?: string; fabricModsFolder?: string }): Promise<GameProcessHandle>
  stop(): Promise<void>
  isRunning(): boolean
}

/** Minecraft session derived from the current player's nickname (ARCHITECTURE §6.1). */
export interface SessionService {
  get(): SessionSummary
  /** Validates (NICKNAME_INVALID), persists via ProfileService, notifies `onChange`. */
  setNickname(name: string): SessionSummary
  /** Throws NICKNAME_REQUIRED when there is no valid nickname. */
  launchSession(): Promise<LaunchSession>
  onChange(cb: (session: SessionSummary) => void): Unsubscribe
}

export interface DiagnosticsPaths {
  logsDir: string
  launcherLog: string
}

export interface DiagnosticsService {
  paths(): DiagnosticsPaths
  /** Begin a new `game-<timestamp>.log` and clear the ring buffer (keeps the last 5 files). */
  startGameLog(versionId: string): void
  appendGameLine(stream: 'stdout' | 'stderr', line: string): void
  /** Lines of the current/last game log (ring buffer of 2000), or of the launcher log. */
  recentLog(source: 'game' | 'launcher', lines: number): string[]
  /** Called with every new game line (main batches and throttles for IPC). */
  onGameLine(cb: (stream: 'stdout' | 'stderr', line: string) => void): Unsubscribe
  /** Redacted diagnostics report for "Скопировать диагностику" (ARCHITECTURE §8). */
  collect(state: GameState | null): Promise<string>
}

/** MC-World servers from the site (item #61). */
export interface ServerService {
  state(): ServerListState
  onChange(cb: (state: ServerListState) => void): Unsubscribe
  /** Fetch the list now; on failure the saved list stays (`failed: true`). Never rejects. */
  refresh(): Promise<ServerListState>
  /** Live status and player count of every listed server (skips one being woken; errors keep the last value). Never rejects. */
  refreshStatuses(): Promise<void>
  find(id: string): LauncherServer | undefined
  /** Put the current list into `<gameDir>/servers.dat` (the game's Multiplayer list), keeping the player's own servers. */
  syncGameDir(gameDir: string): Promise<void>
  /** MC World's own addresses in this folder, in the form of `normalizeAddress`. */
  reservedAddresses(gameDir: string): string[]
}

/** The only place lifecycle transitions happen. The UI drives it; services never call each other. */
export interface GameController {
  state(): GameState
  subscribe(cb: (state: GameState) => void): Unsubscribe
  /** Install if needed, then launch. Concurrent calls start one install. */
  primary(): Promise<void>
  /** Like `primary()`, but the game connects to this MC-World server as soon as it starts. Throws INVALID_INPUT for an unknown id. */
  playOnServer(serverId: string): Promise<void>
  playSeedWorld(world: SeedWorld): Promise<void>
  cancelWake(): void
  install(): Promise<void>
  cancel(): void
  stop(): Promise<void>
  retry(): Promise<void>
  /** CHECK: re-diagnose the selected version (also dismisses an error). */
  refresh(): Promise<void>
}
