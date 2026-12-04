import { spawn } from 'node:child_process'
import { join } from 'node:path'
import {
  DEFAULT_RUNTIME_ALL_URL,
  ProgressTrackerMultiple,
  createDefaultNodeInstallRuntime,
  createJavaRuntimeInstallWorkflow,
  executeInstallWorkflow,
  fetchJavaRuntimeManifest,
  getPotentialJavaLocations,
} from '@xmcl/installer'
import { LauncherError } from '@shared/errors'
import type { CpuArch, JavaProbe } from '@shared/java'
import type { InstallProgress } from '@shared/lifecycle'
import type { JavaRuntimeInstaller } from '@core/ports'

export const PROBE_TIMEOUT_MS = 10_000

/** Mojang's runtime platform keys (ARCHITECTURE §6.4). Windows/Linux entries exist for later ports. */
export function mojangPlatformKey(platform: NodeJS.Platform, arch: string): string {
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-os-arm64' : 'mac-os'
  if (platform === 'win32' && arch === 'x64') return 'windows-x64'
  if (platform === 'linux' && arch === 'x64') return 'linux'
  throw new LauncherError('JAVA_NOT_FOUND', { details: `no Mojang Java runtime for ${platform}/${arch}` })
}

/** `<destDir>/jre.bundle/Contents/Home/bin/java` on macOS (confirmed in S01), `bin/java(.exe)` elsewhere. */
export function managedJavaPath(destDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return join(destDir, 'jre.bundle', 'Contents', 'Home', 'bin', 'java')
  return join(destDir, 'bin', platform === 'win32' ? 'java.exe' : 'java')
}

export function normalizeArch(osArch: string): CpuArch {
  if (osArch === 'aarch64' || osArch === 'arm64') return 'arm64'
  if (osArch === 'x86_64' || osArch === 'amd64' || osArch === 'x64') return 'x64'
  return 'other'
}

/** Major version of a `java.version` string: `21.0.13.1` → 21, `1.8.0_513` → 8, `17` → 17. */
export function javaMajor(version: string): number | undefined {
  const parts = version.split(/[.+_-]/)
  const first = Number(parts[0])
  if (!Number.isInteger(first)) return undefined
  return first === 1 ? (Number.isInteger(Number(parts[1])) ? Number(parts[1]) : undefined) : first
}

/** Parse `java -XshowSettings:properties -version` output (stderr). Throws JAVA_INVALID when it is not a Java. */
export function parseJavaProbeOutput(text: string, path: string): JavaProbe {
  const prop = (k: string): string | undefined => new RegExp(`^\\s*${k.replace(/\./g, '\\.')} = (.+)$`, 'm').exec(text)?.[1]?.trim()
  const version = prop('java.version')
  const osArch = prop('os.arch')
  const major = version === undefined ? undefined : javaMajor(version)
  if (version === undefined || osArch === undefined || major === undefined) {
    throw new LauncherError('JAVA_INVALID', { details: `${path} did not print Java properties` })
  }
  const vendor = prop('java.vendor')
  return { path, version, major, arch: normalizeArch(osArch), ...(vendor ? { vendor } : {}) }
}

/** Run `java -XshowSettings:properties -version` with a timeout. */
export function probeJava(javaPath: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<JavaProbe> {
  return new Promise((resolve, reject) => {
    let out = ''
    let settled = false
    const done = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const child = spawn(javaPath, ['-XshowSettings:properties', '-version'], { stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done(() => reject(new LauncherError('JAVA_INVALID', { details: `${javaPath} did not answer within ${timeoutMs} ms` })))
    }, timeoutMs)
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    child.stderr.on('data', (d: Buffer) => (out += d.toString()))
    child.on('error', (e) => done(() => reject(new LauncherError('JAVA_INVALID', { cause: e, details: `cannot run ${javaPath}: ${e.message}` }))))
    child.on('close', () =>
      done(() => {
        try {
          resolve(parseJavaProbeOutput(out, javaPath))
        } catch (e) {
          reject(e)
        }
      }),
    )
  })
}

interface RuntimeTarget {
  manifest: { url: string; sha1: string; size: number }
  version: { name: string }
}

export class XmclJavaRuntime implements JavaRuntimeInstaller {
  constructor(private readonly platform: NodeJS.Platform = process.platform, private readonly arch: string = process.arch) {}

  probe(javaPath: string): Promise<JavaProbe> {
    return probeJava(javaPath)
  }

  async scan(): Promise<JavaProbe[]> {
    const locations = [...new Set(await getPotentialJavaLocations())]
    const probes = await Promise.allSettled(locations.map((p) => probeJava(p)))
    return probes.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  }

  async install(component: string, destDir: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<string> {
    const key = mojangPlatformKey(this.platform, this.arch)
    const res = await fetch(DEFAULT_RUNTIME_ALL_URL, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) })
    if (!res.ok) throw new LauncherError('JAVA_DOWNLOAD_FAILED', { details: `HTTP ${res.status} from the runtime index` })
    const all = (await res.json()) as Record<string, Record<string, RuntimeTarget[]>>
    const target = all[key]?.[component]?.[0]
    if (!target) throw new LauncherError('JAVA_NOT_FOUND', { details: `Mojang has no ${component} for ${key}` })
    // Reuse the index we already have and keep the abort signal on this request too.
    const manifest = await fetchJavaRuntimeManifest({ target: component, manifestIndex: all as never, signal })
    const totalFiles = Object.values(manifest.files).filter((f) => f.type === 'file').length

    const tracker = new ProgressTrackerMultiple()
    const report = (): void =>
      onProgress({
        step: 'java',
        phase: 'runtime',
        doneBytes: tracker.progress,
        totalBytes: tracker.total > 0 ? tracker.total : null,
        doneFiles: tracker.trackers.filter((t) => t.done).length,
        totalFiles,
      })
    report()
    const timer = setInterval(report, 250)
    try {
      const runtime = createDefaultNodeInstallRuntime({ signal, tracker })
      await executeInstallWorkflow(createJavaRuntimeInstallWorkflow({ target: target as never, destination: destDir }), runtime, { signal, attempts: 3 })
    } finally {
      clearInterval(timer)
    }
    report()
    return managedJavaPath(destDir, this.platform)
  }
}
