import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  ProgressTrackerMultiple,
  createDefaultNodeInstallRuntime,
  diagnoseFile,
  diagnoseInstallation,
  executeInstallManifest,
  resolveAssetMetadataInstallManifest,
  resolveAssetObjectInstallFiles,
  resolveLibraryInstallFiles,
  resolveMinecraftJarInstallFile,
  resolveMinecraftVersionJsonInstallFile,
} from '@xmcl/installer'
import type { InstallFile, InstallManifest } from '@xmcl/installer'
import { MinecraftFolder, Version } from '@xmcl/core'
import type { ResolvedVersion } from '@xmcl/core'
import { LauncherError, toPublicError } from '@shared/errors'
import type { JavaRequirement } from '@shared/java'
import type { InstallPhase, InstallProgress } from '@shared/lifecycle'
import type { MinecraftVersionMeta } from '@shared/versions'
import type { InstallIssueSummary, MinecraftInstaller } from '@core/ports'
import type { ValidationCache } from './validationCache'

export interface XmclInstallerOptions {
  /** Test-only overrides; production never sets them (only Mojang's official hosts are contacted). */
  hosts?: { assetsHost?: string }
  /** Test-only: shorten the retry back-off. */
  retryBaseDelay?: number
  /**
   * Remembers the last full SHA-1 verification. Without it every diagnose hashes every file (about 1 GB); with it only
   * files modified since are re-hashed. Corruption that keeps the size is caught either way.
   */
  validation?: ValidationCache
  /** Minimum interval between progress callbacks (ARCHITECTURE: ≤ 10 updates per second). */
  progressIntervalMs?: number
}

const ATTEMPTS = 3

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false)

/** Map what XMCL throws after its retries to the launcher's error codes. */
export function mapInstallError(e: unknown): LauncherError {
  if (e instanceof LauncherError) return e
  const text = collectMessages(e)
  const base = toPublicError(e).code
  if (base !== 'UNKNOWN' && base !== 'INSTALL_INCOMPLETE') return new LauncherError(base, { cause: e })
  // XMCL: "Cannot recover N install file(s)" = files still invalid (checksum / zip) after every attempt, with no transport error.
  if (/checksum|sha-?1|integrity|corrupt|Cannot recover \d+ install file/i.test(text)) return new LauncherError('CHECKSUM_MISMATCH', { cause: e })
  if (/\b(4\d\d|5\d\d)\b|http|status|download/i.test(text)) return new LauncherError('DOWNLOAD_FAILED', { cause: e })
  return new LauncherError(base === 'INSTALL_INCOMPLETE' ? 'INSTALL_INCOMPLETE' : 'DOWNLOAD_FAILED', { cause: e })
}

function collectMessages(e: unknown): string {
  const out: string[] = []
  const walk = (x: unknown, depth: number): void => {
    if (depth > 5 || x === null || x === undefined) return
    if (x instanceof AggregateError) x.errors.forEach((i) => walk(i, depth + 1))
    if (x instanceof Error) {
      out.push(`${x.name}: ${x.message}`)
      walk(x.cause, depth + 1)
    } else out.push(String(x))
  }
  walk(e, 0)
  return out.join(' | ')
}

export class XmclInstaller implements MinecraftInstaller {
  constructor(private readonly opts: XmclInstallerOptions = {}) {}

  private async parse(versionId: string, gameDir: string): Promise<ResolvedVersion | null> {
    const folder = MinecraftFolder.from(gameDir)
    if (!(await exists(folder.getVersionJson(versionId)))) return null
    try {
      return await Version.parse(folder, versionId)
    } catch {
      return null // an unreadable version JSON counts as not installed (it is re-downloaded)
    }
  }

  private validationKey(versionId: string, gameDir: string): string {
    return `${resolve(gameDir)}|${versionId}`
  }

  async diagnose(versionId: string, gameDir: string): Promise<InstallIssueSummary | null> {
    const resolved = await this.parse(versionId, gameDir)
    if (!resolved) return { missingVersionJson: true, brokenJar: false, brokenLibraries: 0, brokenAssets: 0, assetIndexBroken: false }
    const key = this.validationKey(versionId, gameDir)
    const since = this.opts.validation?.get(key)
    const startedAt = Date.now()
    // XMCL's defaults trust a matching size for assets, and its `strict` flag does the opposite for libraries (size only).
    // `timestamp` is the one option that makes both hash: 0 = hash everything, otherwise only files modified since the last full pass.
    const issue = await diagnoseInstallation(resolved, { timestamp: since ?? 0 })
    const folder = MinecraftFolder.from(gameDir)
    // Files the installer creates that XMCL's diagnose does not look at: the logging config and the `<assets id>.json` index alias.
    const logging = resolved.logging?.client?.file
    const loggingBroken = logging
      ? (await diagnoseFile({ file: folder.getLogConfig(logging.id), expectedChecksum: logging.sha1 ?? '', role: 'logging', hint: 'Reinstall the logging config.' })) !== undefined
      : false
    const aliasMissing = !(await exists(folder.getPath('assets', 'indexes', `${resolved.assets}.json`)))
    const summary: InstallIssueSummary = {
      missingVersionJson: false,
      brokenJar: issue?.jar !== undefined,
      brokenLibraries: issue?.libraries?.length ?? 0,
      brokenAssets: (issue?.assets?.length ?? 0) + (loggingBroken ? 1 : 0),
      assetIndexBroken: issue?.assetsIndex !== undefined || aliasMissing,
    }
    const clean = !issue && !loggingBroken && !aliasMissing
    if (clean) this.opts.validation?.set(key, startedAt)
    else this.opts.validation?.delete(key)
    return clean ? null : summary
  }

  async javaRequirement(versionId: string, gameDir: string): Promise<JavaRequirement | null> {
    const resolved = await this.parse(versionId, gameDir)
    return resolved ? { component: resolved.javaVersion.component, major: resolved.javaVersion.majorVersion } : null
  }

  async install(meta: MinecraftVersionMeta, gameDir: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<void> {
    try {
      await this.run(meta, gameDir, onProgress, signal)
    } catch (e) {
      if (signal.aborted) throw new LauncherError('CANCELLED', { cause: e })
      throw mapInstallError(e)
    }
  }

  private async run(meta: MinecraftVersionMeta, gameDir: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<void> {
    const folder = MinecraftFolder.from(gameDir)
    const interval = this.opts.progressIntervalMs ?? 100
    const stages: { tracker: ProgressTrackerMultiple; files: number }[] = []
    let plannedBytes = 0
    let plannedFiles = 1
    let phase: InstallPhase = 'version'
    let lastEmit = 0

    const emit = (force = false): void => {
      const now = Date.now()
      if (!force && now - lastEmit < interval) return
      lastEmit = now
      const doneBytes = stages.reduce((s, x) => s + x.tracker.progress, 0)
      const knownBytes = stages.reduce((s, x) => s + x.tracker.total, 0)
      const doneFiles = stages.reduce((s, x, i) => s + (i < stages.length - 1 ? x.files : x.tracker.trackers.filter((t) => t.done).length), 0)
      onProgress({
        step: 'game',
        phase,
        doneBytes,
        totalBytes: Math.max(knownBytes, plannedBytes) || null,
        doneFiles: Math.min(doneFiles, plannedFiles),
        totalFiles: plannedFiles,
      })
    }

    const stage = async (id: string, p: InstallPhase, manifest: InstallManifest): Promise<void> => {
      phase = p
      const tracker = new ProgressTrackerMultiple()
      const files = manifest.tasks.reduce((n, t) => n + (t.type === 'files' ? t.files.length : 0), 0)
      stages.push({ tracker, files })
      emit(true)
      const timer = setInterval(() => emit(), interval)
      try {
        const runtime = createDefaultNodeInstallRuntime({ signal, tracker })
        await executeInstallManifest(manifest, runtime, {
          signal,
          attempts: ATTEMPTS,
          ...(this.opts.retryBaseDelay !== undefined ? { retryBaseDelay: this.opts.retryBaseDelay, retryMaxDelay: this.opts.retryBaseDelay * 4 } : {}),
        })
      } finally {
        clearInterval(timer)
      }
      void id
    }
    const filesManifest = (id: string, files: InstallFile[]): InstallManifest => ({ schemaVersion: 1, tasks: [{ id, type: 'files', files }] })

    // 1. version JSON, validated against the manifest's sha1 so a valid copy is never fetched again
    // `replace: true` is XMCL's default for this file; clearing it lets a valid copy be skipped.
    const jsonFile: InstallFile = { ...resolveMinecraftVersionJsonInstallFile(meta, folder), replace: false, checksum: { algorithm: 'sha1', value: meta.sha1 } }
    await stage('version-json', 'version', filesManifest('version-json', [jsonFile]))
    let resolved = await Version.parse(folder, meta.id)

    // 2. asset index (hash layout; diagnoseInstallation expects it, see docs/SPIKE.md problem 4)
    const assetOpts = { useHashForAssetsIndex: true, ...(this.opts.hosts?.assetsHost ? { assetsHost: this.opts.hosts.assetsHost } : {}) }
    plannedFiles += 1
    await stage('asset-index', 'version', resolveAssetMetadataInstallManifest(resolved, folder, assetOpts))
    resolved = await Version.parse(folder, meta.id)

    // 3. client jar + libraries, then asset objects
    const since = this.opts.validation?.get(this.validationKey(meta.id, gameDir))
    // XMCL marks existing assets as valid when only the size matches: never trust that when repairing.
    const untrusted = (f: InstallFile): InstallFile => ({ ...f, trustExistingSize: false, ...(since !== undefined ? { validatedAt: since } : {}) })
    const jar = resolveMinecraftJarInstallFile(resolved)
    const libs = [...(jar ? [jar] : []), ...resolveLibraryInstallFiles(resolved.libraries, folder)].map(untrusted)
    const assets = (await resolveAssetObjectInstallFiles(resolved, folder, assetOpts)).map(untrusted)
    plannedFiles += libs.length + assets.length
    plannedBytes = [...libs, ...assets].reduce((s, f) => s + (f.size ?? 0), 0) + stages.reduce((s, x) => s + x.tracker.total, 0)
    await stage('libraries', 'libraries', filesManifest('libraries', libs))
    await stage('assets', 'assets', filesManifest('assets', assets))
    this.opts.validation?.delete(this.validationKey(meta.id, gameDir)) // the next diagnose does a full pass
    emit(true)
  }
}
