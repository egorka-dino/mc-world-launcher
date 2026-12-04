import { LauncherError, toPublicError } from '@shared/errors'
import type { InstallProgress, InstallStatus } from '@shared/lifecycle'
import type { Logger, MinecraftInstaller } from '../ports'
import type { InstallationService, SettingsService, VersionService } from './types'

export interface InstallationServiceDeps {
  installer: MinecraftInstaller
  versions: Pick<VersionService, 'getMeta'>
  settings: Pick<SettingsService, 'get'>
  logger: Logger
}

/** Status comes from a full diagnose (spec §7), never from the existence of one file. */
export class InstallationServiceImpl implements InstallationService {
  constructor(private readonly d: InstallationServiceDeps) {}

  async status(versionId: string): Promise<Exclude<InstallStatus, 'unknown'>> {
    const issue = await this.d.installer.diagnose(versionId, this.d.settings.get().gameDir)
    if (issue === null) return 'installed'
    return issue.missingVersionJson ? 'missing' : 'partial'
  }

  async install(versionId: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new LauncherError('CANCELLED')
    const meta = await this.d.versions.getMeta(versionId)
    try {
      await this.d.installer.install(meta, this.d.settings.get().gameDir, onProgress, signal)
    } catch (e) {
      const code = toPublicError(e).code
      this.d.logger.warn('install failed', { versionId, code })
      throw e instanceof LauncherError ? e : new LauncherError(code, { cause: e })
    }
  }
}
