import { LauncherError } from '@shared/errors'
import type { Unsubscribe } from '@shared/ipc'
import {
  applySettingsPatch,
  clampMemory,
  defaultSettings,
  settingsLimits,
  settingsPatchSchema,
  settingsSchema,
  settingsSchemaFor,
} from '@shared/settings'
import type { Settings, SettingsLimits, SettingsPatch } from '@shared/settings'
import { DEFAULT_VERSION, SUPPORTED_VERSIONS } from '@shared/versions'
import type { Clock, KeyValueStore, Logger, SystemInfo } from '../ports'
import type { SettingsService } from './types'

export const SETTINGS_KEY = 'settings'
/**
 * Set once the one-time "resource pack is opt-in" migration has run. Up to 0.12 the Workshop pack was on for
 * everyone without asking, so a stored "workshop" from before this marker is reset to "none"; after it, a player
 * who picks Workshop again keeps it. A separate key, so launchers that predate it keep reading the settings.
 */
export const RESOURCE_PACK_OPT_IN_KEY = 'resourcePackOptIn'

export interface SettingsServiceDeps {
  store: KeyValueStore
  system: SystemInfo
  /** Default game directory (`<userData>/game`). */
  defaultGameDir: string
  logger: Logger
  clock?: Clock
  /** Throws GAME_DIR_FORBIDDEN for directories belonging to other launchers (adapters/paths.ts). */
  assertGameDir?: (dir: string) => void
  /** Throws unless `path` is a custom Java approved through the native dialog. */
  assertCustomJava?: (path: string) => void
}

function describeIssue(path: PropertyKey[], message: string): { field: string; reason: string } {
  return { field: path.map(String).join('.') || 'settings', reason: message }
}

export class SettingsServiceImpl implements SettingsService {
  private readonly limits_: SettingsLimits
  private readonly listeners = new Set<(s: Settings) => void>()
  private current: Settings
  private readonly deps: SettingsServiceDeps

  constructor(deps: SettingsServiceDeps) {
    this.deps = deps
    this.limits_ = settingsLimits(deps.system.totalMemoryMb)
    this.current = this.load()
  }

  get(): Settings {
    return structuredClone(this.current)
  }

  limits(): SettingsLimits {
    return this.limits_
  }

  onChange(cb: (settings: Settings) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  update(patch: SettingsPatch): Settings {
    const parsedPatch = settingsPatchSchema.safeParse(patch)
    if (!parsedPatch.success) {
      const issue = parsedPatch.error.issues[0]
      throw new LauncherError('SETTINGS_INVALID', { params: describeIssue(issue?.path ?? [], issue?.message ?? 'invalid'), cause: parsedPatch.error })
    }
    let data = parsedPatch.data
    // Hiding unverified versions while one is selected would leave the selector empty but Play still using it: go back to a verified one.
    if (data.showUnverified === false && data.selectedVersion === undefined && !SUPPORTED_VERSIONS.includes(this.current.selectedVersion)) {
      data = { ...data, selectedVersion: DEFAULT_VERSION }
    }
    const merged = applySettingsPatch(this.current, data)
    const result = settingsSchemaFor(this.limits_).safeParse(merged)
    if (!result.success) {
      const issue = result.error.issues[0]
      throw new LauncherError('SETTINGS_INVALID', { params: describeIssue(issue?.path ?? [], issue?.message ?? 'invalid'), cause: result.error })
    }
    if (parsedPatch.data.gameDir !== undefined) this.deps.assertGameDir?.(result.data.gameDir)
    if (parsedPatch.data.java?.mode === 'custom') this.deps.assertCustomJava?.(parsedPatch.data.java.path)
    this.deps.store.set(SETTINGS_KEY, result.data)
    this.current = result.data
    for (const cb of [...this.listeners]) cb(this.get())
    return this.get()
  }

  private defaults(): Settings {
    return defaultSettings({ totalMemoryMb: this.deps.system.totalMemoryMb, gameDir: this.deps.defaultGameDir })
  }

  private load(): Settings {
    const { store } = this.deps
    const optInMigrated = store.get<unknown>(RESOURCE_PACK_OPT_IN_KEY) === true
    const settings = this.read(optInMigrated)
    // Marked only after the repaired settings are stored, so an interrupted start retries the migration.
    if (!optInMigrated) store.set(RESOURCE_PACK_OPT_IN_KEY, true)
    return settings
  }

  /** Read and repair stored settings; never throws and never discards unreadable data without keeping a copy. */
  private read(optInMigrated: boolean): Settings {
    const { store, logger } = this.deps
    const raw = store.get<unknown>(SETTINGS_KEY)
    if (raw === undefined) {
      const d = this.defaults()
      store.set(SETTINGS_KEY, d)
      return d
    }
    const parsed = settingsSchema.safeParse(raw)
    if (!parsed.success) {
      const stamp = (this.deps.clock ?? { now: Date.now }).now()
      logger.warn('stored settings are invalid; using defaults and keeping a copy', { backupKey: `settingsInvalid_${stamp}`, issues: parsed.error.issues.length })
      store.set(`settingsInvalid_${stamp}`, raw)
      const d = this.defaults()
      store.set(SETTINGS_KEY, d)
      return d
    }
    const settings = parsed.data
    const parsedMemory = settings.memoryMb
    const memoryMb = clampMemory(parsedMemory, this.limits_)
    if (memoryMb !== parsedMemory) {
      logger.warn('stored memory is outside this machine limits; clamped', { was: parsedMemory, now: memoryMb })
      settings.memoryMb = memoryMb
    }
    let resourcePackReset = false
    if (!optInMigrated && settings.resourcePack === 'workshop') {
      logger.info('MC World resource pack is now opt-in; switched the stored Workshop pack off')
      settings.resourcePack = 'none'
      resourcePackReset = true
    }
    if (typeof raw === 'object' && raw !== null &&
      (!('resourcePack' in raw) || 'workshopResourcePack' in raw || memoryMb !== parsedMemory || resourcePackReset)) {
      store.set(SETTINGS_KEY, settings)
    }
    return settings
  }
}
