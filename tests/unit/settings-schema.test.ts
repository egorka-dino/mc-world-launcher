import { describe, expect, it } from 'vitest'
import {
  applySettingsPatch,
  clampMemory,
  defaultSettings,
  settingsLimits,
  settingsPatchSchema,
  settingsSchema,
  settingsSchemaFor,
  usernameSchema,
} from '../../src/shared/settings'

const GB = 1024
const defaults = (totalMemoryMb = 16 * GB) => defaultSettings({ totalMemoryMb, gameDir: '/Users/kid/Library/Application Support/MC World Launcher/game' })

describe('settings defaults', () => {
  it.each([4, 8, 16, 32])('are valid for a %i GB machine', (gb) => {
    const limits = settingsLimits(gb * GB)
    const d = defaults(gb * GB)
    expect(settingsSchemaFor(limits).safeParse(d).success).toBe(true)
    expect(settingsSchema.safeParse(d).success).toBe(true)
  })

  it('use the documented values', () => {
    const d = defaults(16 * GB)
    expect(d).toEqual({
      schemaVersion: 1,
      selectedVersion: '26.3',
      profile: { username: '' },
      memoryMb: 4096,
      java: { mode: 'auto' },
      gameDir: '/Users/kid/Library/Application Support/MC World Launcher/game',
      resourcePack: 'none',
      showUnverified: false,
      serversTab: 'world',
      window: { width: 1000, height: 650, maximized: false },
    })
    expect(defaults(8 * GB).memoryMb).toBe(2048)
    expect(defaults(4 * GB).memoryMb).toBe(2048)
  })

  it('maps the legacy Workshop toggle to no pack and preserves an explicit pack selection', () => {
    const old: Partial<ReturnType<typeof defaults>> = defaults(16 * GB)
    delete old.resourcePack
    expect(settingsSchema.parse({ ...old, profile: { username: 'Player' } }))
      .toMatchObject({ resourcePack: 'none', profile: { username: 'Player' } })
    const disabled = settingsSchema.parse({ ...old, workshopResourcePack: false })
    expect(disabled.resourcePack).toBe('none')
    expect(disabled).not.toHaveProperty('workshopResourcePack')
    expect(settingsSchema.parse({ ...old, workshopResourcePack: true }).resourcePack).toBe('none')
    expect(settingsSchema.parse({ ...old, resourcePack: 'workshop' }).resourcePack).toBe('workshop')
    expect(settingsSchema.parse({ ...old, workshopResourcePack: false, resourcePack: 'set:paintings' }).resourcePack).toBe('set:paintings')
    const stored090 = settingsSchema.parse({ ...old, workshopPack: false })
    expect(stored090.resourcePack).toBe('none')
    expect(stored090).not.toHaveProperty('workshopPack')
  })
})

describe('settingsLimits (DESIGN §5.6)', () => {
  it('max = 75 % of RAM in 0.5 GB steps, capped at 16 GB', () => {
    expect(settingsLimits(8 * GB).maxMb).toBe(6 * GB)
    expect(settingsLimits(16 * GB).maxMb).toBe(12 * GB)
    expect(settingsLimits(32 * GB).maxMb).toBe(16 * GB)
    expect(settingsLimits(64 * GB).maxMb).toBe(16 * GB)
  })
  it('never drops below the minimum on tiny machines', () => {
    const l = settingsLimits(512)
    expect(l.maxMb).toBe(l.minMb)
    expect(l.recommendedMb).toBe(l.minMb)
  })
  it('recommended is clamp(total/4, 2 GB, 4 GB)', () => {
    expect(settingsLimits(8 * GB).recommendedMb).toBe(2 * GB)
    expect(settingsLimits(16 * GB).recommendedMb).toBe(4 * GB)
    expect(settingsLimits(32 * GB).recommendedMb).toBe(4 * GB)
    expect(settingsLimits(12 * GB).recommendedMb).toBe(3 * GB)
  })
  it('warns above 50 % of RAM', () => {
    expect(settingsLimits(16 * GB).warnAboveMb).toBe(8 * GB)
  })
  it('survives garbage input', () => {
    expect(settingsLimits(Number.NaN).maxMb).toBeGreaterThanOrEqual(1024)
  })
})

describe('memory validation', () => {
  it.each([
    [8, 6 * GB, 6 * GB + 1],
    [16, 12 * GB, 12 * GB + 512],
  ])('on a %i GB machine accepts up to the limit and rejects above', (gb, ok, bad) => {
    const schema = settingsSchemaFor(settingsLimits(gb * GB))
    expect(schema.safeParse({ ...defaults(gb * GB), memoryMb: ok }).success).toBe(true)
    expect(schema.safeParse({ ...defaults(gb * GB), memoryMb: bad }).success).toBe(false)
    expect(schema.safeParse({ ...defaults(gb * GB), memoryMb: 512 }).success).toBe(false)
    expect(schema.safeParse({ ...defaults(gb * GB), memoryMb: 2048.5 }).success).toBe(false)
  })

  it('clampMemory snaps to the step grid and into the limits', () => {
    const l = settingsLimits(8 * GB)
    expect(clampMemory(100, l)).toBe(1024)
    expect(clampMemory(999_999, l)).toBe(6 * GB)
    expect(clampMemory(2300, l)).toBe(2048)
    expect(clampMemory(2400, l)).toBe(2560)
    expect(clampMemory(Number.NaN, l)).toBe(l.recommendedMb)
  })
})

describe('java preference', () => {
  const parse = (java: unknown) => settingsSchema.safeParse({ ...defaults(), java })
  it('accepts auto and an absolute custom path', () => {
    expect(parse({ mode: 'auto' }).success).toBe(true)
    expect(parse({ mode: 'custom', path: '/Library/Java/JavaVirtualMachines/x/Contents/Home/bin/java' }).success).toBe(true)
    expect(parse({ mode: 'custom', path: 'C:\\Java\\bin\\java.exe' }).success).toBe(true)
  })
  it('rejects relative, empty, too long and NUL-containing custom paths', () => {
    expect(parse({ mode: 'custom', path: 'bin/java' }).success).toBe(false)
    expect(parse({ mode: 'custom', path: './java' }).success).toBe(false)
    expect(parse({ mode: 'custom', path: '' }).success).toBe(false)
    expect(parse({ mode: 'custom', path: '/' + 'a'.repeat(1024) }).success).toBe(false)
    expect(parse({ mode: 'custom', path: '/ok\0/java' }).success).toBe(false)
    expect(parse({ mode: 'custom' }).success).toBe(false)
    expect(parse({ mode: 'bogus' }).success).toBe(false)
  })
  it('accepts a path of exactly 1024 characters', () => {
    expect(parse({ mode: 'custom', path: '/' + 'a'.repeat(1023) }).success).toBe(true)
  })
})

describe('shape and stripping', () => {
  it('strips unknown keys at every level', () => {
    const parsed = settingsSchema.parse({
      ...defaults(),
      evil: 1,
      profile: { username: 'Steve', token: 'x' },
      window: { width: 1000, height: 650, maximized: false, extra: true },
    })
    expect(parsed).not.toHaveProperty('evil')
    expect(parsed.profile).toEqual({ username: 'Steve' })
    expect(parsed.window).toEqual({ width: 1000, height: 650, maximized: false })
  })
  it('rejects a wrong schemaVersion, missing keys and bad types', () => {
    expect(settingsSchema.safeParse({ ...defaults(), schemaVersion: 2 }).success).toBe(false)
    const rest: Record<string, unknown> = { ...defaults() }
    delete rest['gameDir']
    expect(settingsSchema.safeParse(rest).success).toBe(false)
    expect(settingsSchema.safeParse({ ...defaults(), showUnverified: 'yes' }).success).toBe(false)
    expect(settingsSchema.safeParse({ ...defaults(), gameDir: 'relative/dir' }).success).toBe(false)
    expect(settingsSchema.safeParse({ ...defaults(), selectedVersion: '../../etc' }).success).toBe(false)
  })
  it('window x/y are optional', () => {
    expect(settingsSchema.safeParse({ ...defaults(), window: { width: 900, height: 600, x: -20, y: 40, maximized: true } }).success).toBe(true)
  })
})

describe('username / nickname', () => {
  it.each(['Steve', 'abc', '_x_', 'A1b2C3', 'a'.repeat(16)])('accepts %s', (n) => {
    expect(usernameSchema.safeParse(n).success).toBe(true)
  })
  it.each(['', 'ab', 'a'.repeat(17), 'a b', 'Игорь', 'Steve!', 'st-eve', 'a\n', ' Steve'])('rejects %j', (n) => {
    expect(usernameSchema.safeParse(n).success).toBe(false)
  })
  it('settings allow the empty string (not chosen yet) but nothing else invalid', () => {
    expect(settingsSchema.safeParse({ ...defaults(), profile: { username: '' } }).success).toBe(true)
    expect(settingsSchema.safeParse({ ...defaults(), profile: { username: 'ab' } }).success).toBe(false)
  })
})

describe('settingsPatchSchema + applySettingsPatch', () => {
  it('accepts partial patches and rejects unknown keys and bad values', () => {
    expect(settingsPatchSchema.safeParse({}).success).toBe(true)
    expect(settingsPatchSchema.safeParse({ memoryMb: 4096 }).success).toBe(true)
    expect(settingsPatchSchema.safeParse({ window: { width: 1100 } }).success).toBe(true)
    expect(settingsPatchSchema.safeParse({ profile: { username: 'Steve' } }).success).toBe(true)
    expect(settingsPatchSchema.safeParse({ resourcePack: 'set:music' }).success).toBe(true)
    expect(settingsPatchSchema.safeParse({ resourcePack: 'set:' }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ resourcePack: false }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ schemaVersion: 1 }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ memoryMb: -1 }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ memoryMb: '4096' }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ nope: true }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ java: { mode: 'custom', path: 'rel' } }).success).toBe(false)
  })
  it('merges profile and window field by field and replaces java', () => {
    const cur = { ...defaults(), window: { width: 1000, height: 650, x: 5, y: 6, maximized: false } }
    const next = applySettingsPatch(cur, {
      profile: { username: 'Steve' },
      window: { width: 1200 },
      java: { mode: 'custom', path: '/x/java' },
      memoryMb: 3072,
    })
    expect(next.profile.username).toBe('Steve')
    expect(next.window).toEqual({ width: 1200, height: 650, x: 5, y: 6, maximized: false })
    expect(next.java).toEqual({ mode: 'custom', path: '/x/java' })
    expect(next.memoryMb).toBe(3072)
    expect(next.gameDir).toBe(cur.gameDir)
  })
  it('ignores keys explicitly set to undefined and does not mutate the input', () => {
    const cur = defaults()
    const copy = structuredClone(cur)
    const next = applySettingsPatch(cur, { memoryMb: undefined, window: { width: undefined } })
    expect(next).toEqual(cur)
    expect(cur).toEqual(copy)
  })
})
