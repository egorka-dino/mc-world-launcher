import type { Plugin } from '@shared/plugins'
import type { JavaProbe, JavaRequirement } from '@shared/java'
import type { InstallProgress } from '@shared/lifecycle'
import type { SeedWorld } from '@shared/seedWorld'
import type { LaunchSession } from '@shared/session'
import type { JoinTarget, ServerList } from '@shared/servers'
import type { WardrobeKind, WardrobePage, WardrobeSelection } from '@shared/wardrobe'
import type { MinecraftVersionMeta, RawVersionManifest } from '@shared/versions'

/** Ports implemented by adapters (ARCHITECTURE §4). `src/core` depends on these, never on Electron or XMCL directly. */

export interface KeyValueStore {
  get<T>(key: string): T | undefined
  set<T>(key: string, value: T): void
}

export interface AccountProfile {
  nickname: string | null
  displayName: string
  avatarUrl: string | null
}

export interface AccountTokens {
  access_token: string
  refresh_token: string
  expires_in: number
  /** Granted scopes, when the site reports them (space separated). */
  scope?: string | undefined
}

/**
 * `details` of the ACCOUNT_UNAVAILABLE error for a request that failed before it reached the site (no network, DNS, refused
 * connection). A refresh token sent this way was never seen by the site, so it is still the current one.
 */
export const REQUEST_NOT_SENT = 'request not sent'

export interface McWorldAccountApi {
  /** Browser consent and code exchange for everything the launcher uses (profile and wardrobe). */
  authorize(signal: AbortSignal): Promise<AccountTokens>
  refresh(refreshToken: string): Promise<AccountTokens>
  revoke(refreshToken: string): Promise<void>
  openProfile(): Promise<void>
  me(token: string): Promise<AccountProfile>
  accountKey(refreshToken: string): string | null
  players(token: string, id: string): Promise<{ players: string[] } | { retryAfterMs: number }>
}

/** The MC World catalog (contract v1): the site shows it only to accounts with the feature. */
/** A download that can be called off; `onBytes` — how many more have come. */
export interface Transfer { signal?: AbortSignal | undefined; onBytes?: ((count: number) => void) | undefined }

export interface McWorldPluginsApi {
  features(token: string): Promise<string[]>
  plugins(token: string, place: { minecraft: string; side: 'client' | 'server' }): Promise<Plugin[]>
  plugin(token: string, slug: string): Promise<Plugin>
}

/** `/api/launcher/wardrobe/{skins|capes}` (ARCHITECTURE §17). Each call takes a bearer token with the wardrobe scope. */
export interface McWorldWardrobeApi {
  wardrobeList<K extends WardrobeKind>(token: string, kind: K, cursor: string | null): Promise<Omit<WardrobePage<K>, 'accountId'>>
  /** The raw PNG, checked by content type, size and signature. */
  wardrobeTexture(token: string, kind: WardrobeKind, id: string): Promise<{ png: Uint8Array; width: number; height: number }>
  wardrobeSelect(token: string, kind: WardrobeKind, id: string | null, previousId: string | null): Promise<Omit<WardrobeSelection, 'accountId'>>
}

export interface StoredAccount {
  id: string
  accountKey?: string | undefined
  profile: AccountProfile
  encryptedRefreshToken: string | null
  refreshExpiresAt: number
  refreshUncertain: boolean
}

export interface SavedAccounts {
  selected: string | null
  accounts: StoredAccount[]
}

export interface McWorldAccountStore {
  read(): SavedAccounts
  save(state: SavedAccounts): void
  checkAvailable(): Promise<void>
  encrypt(token: string): Promise<string>
  decrypt(account: StoredAccount): Promise<string>
}

export interface Logger {
  info(msg: string, data?: object): void
  warn(msg: string, data?: object): void
  error(msg: string, data?: object): void
}

export interface Http {
  getJson<T>(url: string, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<T>
}

export interface Clock {
  now(): number
}

export interface SystemInfo {
  platform: 'darwin' | 'win32' | 'linux'
  arch: 'arm64' | 'x64'
  totalMemoryMb: number
}

export interface VersionManifestSource {
  /** piston-meta `version_manifest_v2.json` (carries sha1). */
  fetch(signal?: AbortSignal): Promise<RawVersionManifest>
}

/** Summary of `diagnoseInstallation` (spec §7: never a single-file existence check). */
export interface InstallIssueSummary {
  /** The version JSON itself is absent: nothing usable is installed (status `missing`). */
  missingVersionJson: boolean
  brokenJar: boolean
  brokenLibraries: number
  brokenAssets: number
  assetIndexBroken: boolean
}

export interface MinecraftInstaller {
  /** `null` = complete and valid. */
  diagnose(versionId: string, gameDir: string): Promise<InstallIssueSummary | null>
  /** Rejects with LauncherError(CANCELLED) when `signal` aborts. Already-valid files are skipped. */
  install(
    meta: MinecraftVersionMeta,
    gameDir: string,
    onProgress: (p: InstallProgress) => void,
    signal: AbortSignal,
  ): Promise<void>
  /** Java requirement from the installed version JSON (`javaVersion`), if the JSON is present. */
  javaRequirement(versionId: string, gameDir: string): Promise<JavaRequirement | null>
}

export interface JavaRuntimeInstaller {
  /** Installs Mojang's runtime `component` into `destDir` and returns the java executable path. */
  install(component: string, destDir: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<string>
  /** Runs java, returns version, major and arch. Rejects with JAVA_INVALID when it is not a working Java. */
  probe(javaPath: string): Promise<JavaProbe>
  /** `getPotentialJavaLocations` + `scanLocalJava`. */
  scan(): Promise<JavaProbe[]>
}

export interface LaunchRequest {
  playtimeId?: string
  gameDir: string
  versionId: string
  javaPath: string
  memoryMb: number
  session: LaunchSession
  /** Connect to this server right after the game starts (quick play). */
  server?: JoinTarget | undefined
  seedWorld?: SeedWorld
  fabricModsFile?: string
  /** Instead of `mods/` in the game folder, for this launch only. */
  fabricModsFolder?: string
}

export interface GameProcessHandle {
  pid: number
  onOutput(cb: (stream: 'stdout' | 'stderr', line: string) => void): void
  /** Liveness check for a process adopted without a ChildProcess. */
  isAlive?(): boolean
  /** Actual child exit, before its output pipes finish draining. */
  onProcessExit?(cb: () => void): void
  onExit(cb: (code: number | null, signal: string | null) => void): void
  kill(signal?: 'SIGTERM' | 'SIGKILL'): void
}

export interface GameProcessLauncher {
  /** Rejects with LauncherError(LAUNCH_FAILED) when the process cannot be started. */
  start(opts: LaunchRequest): Promise<GameProcessHandle>
}

/** The MC-World server list on the site (`GET /api/launcher/servers`). Rejects when it cannot be fetched or parsed. */
export interface ServerListSource {
  fetch(signal?: AbortSignal): Promise<ServerList>
}

/** One server as the game's Multiplayer list stores it. `ip` is `host` or `host:port`. */
export interface ServersDatEntry {
  name: string
  ip: string
}

/** One entry of the list as the player has it. `address` is null for what the launcher cannot join (IPv6, garbage). */
export interface ServersDatItem {
  address: string | null
  name: string
  /** Written by the game itself for a direct connection; not shown in its list. */
  hidden: boolean
  icon: string | null
}

export interface ServersDatEdit {
  /** Addresses whose entries go away, hidden ones too. */
  remove: readonly string[]
  rename: ReadonlyMap<string, string>
  /** Shown at the end of the list, or where a hidden entry already is. */
  add: readonly ServersDatEntry[]
}

/** The answer of a server to the status question. All of it is somebody else's data. */
export interface ServerPing {
  protocol: number
  versionName: string
  players: { online: number; max: number } | null
  icon: string | null
  /** The server says that only players with the Minecraft licence get in. False does not mean that it lets everybody in. */
  checksLicense: boolean
  /** Where the connection really goes (after SRV). */
  target: JoinTarget
}

/** `<gameDir>/servers.dat`: the game's Multiplayer list. */
export interface ServersDatFile {
  /**
   * Write `wanted` into the list, keep the player's own servers, remove the ones in `previouslyManaged` that are no longer
   * wanted. Returns the addresses now managed by the launcher. Rejects (and writes nothing) when the file cannot be read.
   */
  sync(gameDir: string, wanted: readonly ServersDatEntry[], previouslyManaged: readonly string[]): Promise<{ managed: string[]; changed: boolean }>
  /**
   * Shows the list to `decide` and makes the changes it asks for (null: only read); everything else in the file stays as it was, in the same
   * order. Returns the list after the change. Null means that there is no file. Rejects (and writes nothing) when the file cannot be read.
   */
  edit(gameDir: string, decide: (items: ServersDatItem[] | null) => ServersDatEdit | null): Promise<ServersDatItem[] | null>
}

/** A file the launcher downloads to an exact path, checked by size and SHA-256 (MC-World skins, ARCHITECTURE §16). */
export interface PinnedDownload {
  path: string
  url: string
  size: number
  sha256: string
}

export interface PinnedResource extends Omit<PinnedDownload, 'url'> {
  resource: string
}

/** File operations for setting up skins in a game folder. Paths are absolute. */
export interface SkinFiles {
  /** Install missing or invalid files; keep valid files and reject when one stays invalid. */
  ensure(files: readonly (PinnedDownload | PinnedResource)[], signal: AbortSignal): Promise<void>
  /** File names in a directory; `[]` when it does not exist. */
  list(dir: string): Promise<string[]>
  /** File contents, or null when the file does not exist. */
  read(path: string): Promise<string | null>
  /** Write (through a temp file) unless the file already has exactly this text. Returns whether it wrote. */
  write(path: string, text: string): Promise<boolean>
  /** Delete one file; a missing file is fine. */
  remove(path: string): Promise<void>
}
