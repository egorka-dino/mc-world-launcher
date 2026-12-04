import type { PlatformUpdater } from './UpdateService'

/**
 * The fallback updater: this install cannot replace itself, so a newer version is only announced and the player is sent to
 * the download page. Also what runs on platforms without an in-place updater.
 */
export const manualUpdater: PlatformUpdater = {
  canUpdateInPlace: () => false,
  pickFile: () => undefined,
  download: () => Promise.reject(new Error('manual updater does not download')),
  apply: () => Promise.reject(new Error('manual updater does not apply')),
  startup: () => Promise.resolve({}),
}
