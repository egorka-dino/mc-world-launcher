import { join } from 'node:path'
import { LauncherError, toPublicError } from '@shared/errors'
import type { JavaProbe, JavaRequirement, ResolvedJava } from '@shared/java'
import type { InstallProgress } from '@shared/lifecycle'
import type { Logger, JavaRuntimeInstaller, MinecraftInstaller, SystemInfo } from '../ports'
import type { JavaResolution, JavaService, SettingsService } from './types'

/**
 * Requirements for versions whose version JSON is not installed yet (a fresh install needs Java before the
 * game). Once the JSON exists, its `javaVersion` wins.
 */
export const KNOWN_JAVA_REQUIREMENTS: Record<string, JavaRequirement> = {
  '1.21.1': { component: 'java-runtime-delta', major: 21 },
  '26.3': { component: 'java-runtime-epsilon', major: 25 },
}

/**
 * Pure choice among probed candidates for `auto` mode: the major must match, the architecture must equal the
 * system's (an x64 JVM on Apple Silicon cannot load arm64 LWJGL natives), managed beats system, order is kept.
 */
export function selectJava(requirement: JavaRequirement, candidates: readonly ResolvedJava[], systemArch: SystemInfo['arch']): JavaResolution {
  const fits = candidates.filter((c) => c.major === requirement.major && c.arch === systemArch)
  const best = fits.find((c) => c.source === 'managed') ?? fits.find((c) => c.source === 'system')
  return best ? { found: best } : { missing: requirement }
}

export interface JavaServiceDeps {
  settings: SettingsService
  installer: Pick<MinecraftInstaller, 'javaRequirement'>
  runtime: JavaRuntimeInstaller
  system: SystemInfo
  runtimesDir: string
  /** Absolute java path inside a managed runtime folder (adapters/xmcl/javaRuntime.ts `managedJavaPath`). */
  managedJavaPath: (runtimeDir: string) => string
  logger: Logger
  /** Reads the Java requirement from the official version JSON (downloaded and checked against the manifest's sha1) for versions that are not installed and not in the known table. */
  fetchRequirement?: (versionId: string) => Promise<JavaRequirement>
  /** True for a custom Java the player picked in the native dialog. Anything else is never executed. */
  isApprovedCustom: (path: string) => boolean
}

const PASS_THROUGH = new Set(['CANCELLED', 'DISK_FULL', 'PERMISSION_DENIED', 'NETWORK_OFFLINE', 'JAVA_NOT_FOUND', 'JAVA_INVALID', 'JAVA_WRONG_VERSION', 'JAVA_WRONG_ARCH'])

export class JavaServiceImpl implements JavaService {
  constructor(private readonly d: JavaServiceDeps) {}

  async requirement(versionId: string): Promise<JavaRequirement> {
    const installed = await this.d.installer.javaRequirement(versionId, this.d.settings.get().gameDir).catch(() => null)
    let req = installed ?? KNOWN_JAVA_REQUIREMENTS[versionId]
    if (!req && this.d.fetchRequirement) req = await this.d.fetchRequirement(versionId)
    if (!req) throw new LauncherError('JAVA_NOT_FOUND', { details: `the Java requirement of ${versionId} is unknown until the version is installed` })
    return req
  }

  async resolve(versionId: string): Promise<JavaResolution> {
    const requirement = await this.requirement(versionId)
    const pref = this.d.settings.get().java
    if (pref.mode === 'custom') {
      // Never auto-replaced: a bad custom Java is an error the user fixes, not something we silently work around.
      this.requireApproved(pref.path)
      return { found: { ...(await this.check(pref.path, requirement)), source: 'custom' } }
    }
    const candidates: ResolvedJava[] = []
    const managed = this.d.managedJavaPath(join(this.d.runtimesDir, requirement.component))
    const probedManaged = await this.d.runtime.probe(managed).catch(() => undefined)
    if (probedManaged) candidates.push({ ...probedManaged, source: 'managed' })
    for (const p of await this.d.runtime.scan().catch(() => [] as JavaProbe[])) candidates.push({ ...p, source: 'system' })
    return selectJava(requirement, candidates, this.d.system.arch)
  }

  async ensure(versionId: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<ResolvedJava> {
    const resolution = await this.resolve(versionId)
    if ('found' in resolution) return resolution.found
    const { component } = resolution.missing
    let path: string
    try {
      path = await this.d.runtime.install(component, join(this.d.runtimesDir, component), onProgress, signal)
    } catch (e) {
      const code = toPublicError(e).code
      throw new LauncherError(PASS_THROUGH.has(code) ? (code as never) : 'JAVA_DOWNLOAD_FAILED', { cause: e })
    }
    const probe = await this.check(path, resolution.missing)
    return { ...probe, source: 'managed' }
  }

  async validateCustom(path: string): Promise<JavaProbe> {
    this.requireApproved(path) // before anything is run
    const versionId = this.d.settings.get().selectedVersion
    return this.check(path, await this.requirement(versionId))
  }

  /** Javas found on this computer, plus the launcher's own runtime for the selected version when it is installed (the settings screen shows it as "скачана лаунчером"). */
  async detect(): Promise<JavaProbe[]> {
    const scanned = await this.d.runtime.scan()
    const managed = await this.requirement(this.d.settings.get().selectedVersion)
      .then((r) => this.d.runtime.probe(this.d.managedJavaPath(join(this.d.runtimesDir, r.component))))
      .catch(() => undefined)
    const system = scanned.filter((p) => p.path !== managed?.path).map((p) => ({ ...p, origin: 'system' as const }))
    return managed ? [{ ...managed, origin: 'managed' as const }, ...system] : system
  }

  private requireApproved(path: string): void {
    if (!this.d.isApprovedCustom(path)) {
      throw new LauncherError('JAVA_INVALID', { details: 'this Java was not chosen with the file dialog, so it is not run' })
    }
  }

  /** Probe `path` and compare with the requirement: JAVA_INVALID / JAVA_WRONG_VERSION / JAVA_WRONG_ARCH. */
  private async check(path: string, requirement: JavaRequirement): Promise<JavaProbe> {
    const probe = await this.d.runtime.probe(path)
    if (probe.major !== requirement.major) {
      throw new LauncherError('JAVA_WRONG_VERSION', { params: { required: requirement.major, found: probe.major } })
    }
    if (probe.arch !== this.d.system.arch) throw new LauncherError('JAVA_WRONG_ARCH', { params: { arch: this.d.system.arch } })
    return probe
  }
}
