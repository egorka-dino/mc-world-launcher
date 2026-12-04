import type { JavaProbe, JavaRequirement } from '@shared/java'
import type { InstallProgress } from '@shared/lifecycle'
import type { LaunchSession } from '@shared/session'
import type { MinecraftVersionMeta, RawVersionManifest } from '@shared/versions'

/** Ports implemented by adapters (ARCHITECTURE §4). `src/core` depends on these, never on Electron or XMCL directly. */

export interface KeyValueStore {
  get<T>(key: string): T | undefined
  set<T>(key: string, value: T): void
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
  gameDir: string
  versionId: string
  javaPath: string
  memoryMb: number
  session: LaunchSession
}

export interface GameProcessHandle {
  pid: number
  onOutput(cb: (stream: 'stdout' | 'stderr', line: string) => void): void
  onExit(cb: (code: number | null, signal: string | null) => void): void
  kill(signal?: 'SIGTERM' | 'SIGKILL'): void
}

export interface GameProcessLauncher {
  /** Rejects with LauncherError(LAUNCH_FAILED) when the process cannot be started. */
  start(opts: LaunchRequest): Promise<GameProcessHandle>
}
