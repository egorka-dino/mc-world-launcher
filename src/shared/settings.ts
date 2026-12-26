import { z } from 'zod'
import { resourcePackSelectionSchema } from './resourcePacks'
import { DEFAULT_VERSION, versionIdSchema } from './versions'

/** Offline nickname rule (A§4): also the Minecraft-compatible username rule. Empty string means "not set". */
export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/
export const usernameSchema = z.string().regex(USERNAME_PATTERN)
/** Stored form: a valid username or the empty string (no nickname chosen yet). */
export const storedUsernameSchema = z.union([z.literal(''), usernameSchema])

export const SETTINGS_SCHEMA_VERSION = 1
export const MEMORY_MIN_MB = 1024
export const MEMORY_ABSOLUTE_MAX_MB = 16384
export const MEMORY_STEP_MB = 512
export const MAX_PATH_LENGTH = 1024

/** Absolute POSIX path or Windows drive path, no NUL, 1..1024 chars. Existence is checked by services, not here. */
export const absolutePathSchema = z
  .string()
  .min(1)
  .max(MAX_PATH_LENGTH)
  .refine((p) => !p.includes('\0'), 'path contains a NUL byte')
  .refine((p) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p), 'path must be absolute')

export const javaPreferenceSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('auto') }),
  z.object({ mode: z.literal('custom'), path: absolutePathSchema }),
])

/** The tab of the servers panel that was open last. */
export const SERVERS_TABS = ['world', 'local', 'external'] as const
export type ServersTab = (typeof SERVERS_TABS)[number]
const serversTabSchema = z.enum(SERVERS_TABS)

export const windowPrefsSchema = z.object({
  width: z.int().min(200).max(20000),
  height: z.int().min(200).max(20000),
  x: z.int().min(-20000).max(20000).optional(),
  y: z.int().min(-20000).max(20000).optional(),
  maximized: z.boolean(),
})

export interface SettingsLimits {
  minMb: number
  maxMb: number
  stepMb: number
  /** Default and "Рекомендуем" value: clamp(total / 4, 2 GB, 4 GB) rounded to 0.5 GB, then clamped to the limits. */
  recommendedMb: number
  /** Above this the UI shows the "Много памяти" warning (50 % of RAM). */
  warnAboveMb: number
}

const roundDownTo = (n: number, step: number): number => Math.floor(n / step) * step
const roundTo = (n: number, step: number): number => Math.round(n / step) * step
export const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** Memory limits for a machine (DESIGN §5.6): max = 75 % of RAM in 512 MB steps, capped at 16 GB, never below the minimum. */
export function settingsLimits(totalMemoryMb: number): SettingsLimits {
  const total = Number.isFinite(totalMemoryMb) && totalMemoryMb > 0 ? totalMemoryMb : MEMORY_MIN_MB * 4
  const maxMb = clamp(roundDownTo(total * 0.75, MEMORY_STEP_MB), MEMORY_MIN_MB, MEMORY_ABSOLUTE_MAX_MB)
  const recommendedMb = clamp(roundTo(clamp(total / 4, 2048, 4096), MEMORY_STEP_MB), MEMORY_MIN_MB, maxMb)
  return { minMb: MEMORY_MIN_MB, maxMb, stepMb: MEMORY_STEP_MB, recommendedMb, warnAboveMb: Math.floor(total / 2) }
}

/** Clamp a memory value into the machine's limits and onto the step grid. */
export function clampMemory(mb: number, limits: SettingsLimits): number {
  const stepped = roundTo(mb, limits.stepMb)
  return clamp(Number.isFinite(stepped) ? stepped : limits.recommendedMb, limits.minMb, limits.maxMb)
}

const baseSettingsShape = {
  schemaVersion: z.literal(SETTINGS_SCHEMA_VERSION),
  selectedVersion: versionIdSchema,
  profile: z.object({ username: storedUsernameSchema }),
  memoryMb: z.int().min(MEMORY_MIN_MB).max(MEMORY_ABSOLUTE_MAX_MB),
  java: javaPreferenceSchema,
  gameDir: absolutePathSchema,
  resourcePack: resourcePackSelectionSchema,
  showUnverified: z.boolean(),
  // Not in the settings of older launchers; a tab this one does not know is no reason to lose the rest.
  serversTab: serversTabSchema.catch('world'),
  window: windowPrefsSchema,
}

/** Machine-independent schema: unknown keys are stripped, memory is bounded by the absolute limits only. */
export const settingsSchema = z.preprocess((raw) => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || 'resourcePack' in raw) return raw
  // Settings from before the selector (the `workshopResourcePack` toggle or nothing): the pack is opt-in, so no pack.
  return { ...raw, resourcePack: 'none' }
}, z.object(baseSettingsShape))

/** Same schema with the machine's memory ceiling (`settingsLimits(totalMemoryMb).maxMb`) enforced; used by SettingsService. */
export function settingsSchemaFor(limits: SettingsLimits) {
  return z.object({
    ...baseSettingsShape,
    memoryMb: z.int().min(limits.minMb).max(limits.maxMb),
  })
}

export type Settings = z.infer<typeof settingsSchema>
export type JavaPreference = z.infer<typeof javaPreferenceSchema>
export type WindowPrefs = z.infer<typeof windowPrefsSchema>

/** Partial update: top-level keys optional, `profile` and `window` merge field by field, `java` replaces. Unknown keys are rejected. */
export const settingsPatchSchema = z
  .object({
    selectedVersion: baseSettingsShape.selectedVersion,
    profile: z.object({ username: storedUsernameSchema }).partial(),
    memoryMb: baseSettingsShape.memoryMb,
    java: javaPreferenceSchema,
    gameDir: absolutePathSchema,
    resourcePack: resourcePackSelectionSchema,
    showUnverified: z.boolean(),
    serversTab: serversTabSchema,
    window: windowPrefsSchema.partial(),
  })
  .partial()
  .strict()

export type SettingsPatch = z.infer<typeof settingsPatchSchema>

export const DEFAULT_WINDOW: WindowPrefs = { width: 1000, height: 650, maximized: false }

export interface SettingsDefaultsInput {
  totalMemoryMb: number
  /** Default game directory: `<userData>/game` (ARCHITECTURE §7). */
  gameDir: string
}

export function defaultSettings({ totalMemoryMb, gameDir }: SettingsDefaultsInput): Settings {
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    selectedVersion: DEFAULT_VERSION,
    profile: { username: '' },
    memoryMb: settingsLimits(totalMemoryMb).recommendedMb,
    java: { mode: 'auto' },
    gameDir,
    resourcePack: 'none',
    showUnverified: false,
    serversTab: 'world',
    window: { ...DEFAULT_WINDOW },
  }
}

/** Apply a validated patch to settings (pure; the caller validates the result with `settingsSchemaFor`). */
export function applySettingsPatch(current: Settings, patch: SettingsPatch): Settings {
  const { profile, window, ...rest } = patch
  const definedRest = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined))
  return {
    ...current,
    ...definedRest,
    profile: { ...current.profile, ...stripUndefined(profile) } as Settings['profile'],
    window: { ...current.window, ...stripUndefined(window) } as Settings['window'],
  }
}

function stripUndefined<T extends object>(o: T | undefined): Partial<T> {
  return o === undefined ? {} : (Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>)
}
