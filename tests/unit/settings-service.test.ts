import { describe, expect, it, vi } from 'vitest'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import { RESOURCE_PACK_OPT_IN_KEY, SETTINGS_KEY, SettingsServiceImpl } from '../../src/core/services/SettingsService'
import { LauncherError } from '../../src/shared/errors'
import { spyLogger, system } from '../helpers/testDeps'

const GAME = '/Users/kid/Library/Application Support/MC World Launcher/game'
function make(gb = 16, store = new MemoryStore(), extra: { assertGameDir?: (d: string) => void } = {}) {
  const logger = spyLogger()
  const svc = new SettingsServiceImpl({ store, system: system(gb), defaultGameDir: GAME, logger, ...extra })
  return { svc, store, logger }
}
const codeOf = (fn: () => unknown): unknown => {
  try { fn() } catch (e) { return e instanceof LauncherError ? e.code : e }
  return undefined
}

describe('SettingsService: custom Java must be approved (review finding 1)', () => {
  it('refuses a custom Java path that was not approved and writes nothing', () => {
    const store = new MemoryStore()
    const approved = new Set(['/ok/java'])
    const svc = new SettingsServiceImpl({ store, system: system(16), defaultGameDir: GAME, logger: spyLogger(), assertCustomJava: (p) => { if (!approved.has(p)) throw new LauncherError('SETTINGS_INVALID', { params: { field: 'java.path', reason: 'x' } }) } })
    expect(codeOf(() => svc.update({ java: { mode: 'custom', path: '/tmp/evil.sh' } }))).toBe('SETTINGS_INVALID')
    expect(svc.get().java).toEqual({ mode: 'auto' })
    expect(svc.update({ java: { mode: 'custom', path: '/ok/java' } }).java).toEqual({ mode: 'custom', path: '/ok/java' })
    expect(svc.update({ java: { mode: 'auto' } }).java).toEqual({ mode: 'auto' }) // going back to Auto needs no approval
  })
})

describe('SettingsService: unverified versions (review finding 10)', () => {
  it('hiding unverified versions while one is selected goes back to the verified version', () => {
    const { svc } = make()
    svc.update({ showUnverified: true })
    svc.update({ selectedVersion: '1.20.4' })
    expect(svc.update({ showUnverified: false })).toMatchObject({ showUnverified: false, selectedVersion: '26.3' })
  })
  it('a saved 1.21.1 stays 1.21.1 although the default is 26.3', () => {
    const { svc } = make()
    svc.update({ selectedVersion: '1.21.1' })
    expect(svc.update({ showUnverified: false }).selectedVersion).toBe('1.21.1')
    expect(svc.get().selectedVersion).toBe('1.21.1')
  })
  it('keeps the selection when it is verified or when the patch chooses a version itself', () => {
    const { svc } = make()
    expect(svc.update({ showUnverified: false }).selectedVersion).toBe('26.3')
    svc.update({ showUnverified: true })
    expect(svc.update({ showUnverified: false, selectedVersion: '1.21.1' }).selectedVersion).toBe('1.21.1')
  })
})

describe('SettingsService', () => {
  it('writes defaults on first start', () => {
    const { svc, store } = make()
    expect(svc.get()).toMatchObject({ selectedVersion: '26.3', memoryMb: 4096, gameDir: GAME, profile: { username: '' } })
    expect(store.get(SETTINGS_KEY)).toEqual(svc.get())
  })

  it('installs no resource pack by default and marks the opt-in migration as done', () => {
    const { svc, store } = make()
    expect(svc.get().resourcePack).toBe('none')
    expect(store.get(RESOURCE_PACK_OPT_IN_KEY)).toBe(true)
  })

  it('persists the Workshop toggle migration immediately and saves set selections across restart', () => {
    const { svc } = make()
    const legacy: Partial<ReturnType<typeof svc.get>> = svc.get()
    delete legacy.resourcePack
    for (const workshopResourcePack of [false, true]) {
      const store = new MemoryStore()
      store.set(SETTINGS_KEY, { ...legacy, workshopResourcePack })
      const migrated = make(16, store).svc
      expect(migrated.get().resourcePack).toBe('none')
      expect(store.get(SETTINGS_KEY)).toEqual({ ...legacy, resourcePack: 'none' })
      migrated.update({ resourcePack: 'set:music' })
      expect(make(16, store).svc.get().resourcePack).toBe('set:music')
    }
  })

  it('switches a Workshop pack nobody chose off once, and keeps it when the player picks it again', () => {
    const { svc } = make()
    const stored = { ...svc.get(), profile: { username: 'Player' }, resourcePack: 'workshop' }
    const store = new MemoryStore()
    store.set(SETTINGS_KEY, stored)
    const { svc: migrated, logger } = make(16, store)
    expect(migrated.get().resourcePack).toBe('none')
    expect(store.get(SETTINGS_KEY)).toEqual({ ...stored, resourcePack: 'none' })
    expect(store.get(RESOURCE_PACK_OPT_IN_KEY)).toBe(true)
    expect(logger.entries).toContainEqual(expect.objectContaining({ level: 'info', msg: expect.stringContaining('opt-in') }))

    migrated.update({ resourcePack: 'workshop' })
    const restarted = make(16, store).svc
    expect(restarted.get()).toMatchObject({ resourcePack: 'workshop', profile: { username: 'Player' } })
    expect(make(16, store).svc.get().resourcePack).toBe('workshop')
  })

  it('keeps a chosen set and no pack through the migration', () => {
    const { svc } = make()
    for (const resourcePack of ['set:music', 'none'] as const) {
      const store = new MemoryStore()
      store.set(SETTINGS_KEY, { ...svc.get(), resourcePack })
      expect(make(16, store).svc.get().resourcePack).toBe(resourcePack)
      expect(store.get(SETTINGS_KEY)).toMatchObject({ resourcePack })
      expect(store.get(RESOURCE_PACK_OPT_IN_KEY)).toBe(true)
    }
  })

  it('update merges, persists and notifies', () => {
    const { svc, store } = make()
    const cb = vi.fn()
    svc.onChange(cb)
    const next = svc.update({ memoryMb: 6144, window: { width: 1100 } })
    expect(next.memoryMb).toBe(6144)
    expect(next.window).toEqual({ width: 1100, height: 650, maximized: false })
    expect((store.get(SETTINGS_KEY) as { memoryMb: number }).memoryMb).toBe(6144)
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('get returns a copy', () => {
    const { svc } = make()
    svc.get().profile.username = 'hacked'
    expect(svc.get().profile.username).toBe('')
  })

  it.each([
    [{ memoryMb: -1 }],
    [{ memoryMb: 999_999 }],
    [{ memoryMb: 12 * 1024 + 512 }], // above the 16 GB machine limit
    [{ java: { mode: 'custom', path: 'rel/java' } }],
    [{ gameDir: 'relative' }],
    [{ profile: { username: 'x' } }],
    [{ bogus: 1 }],
  ])('rejects invalid patch %j with SETTINGS_INVALID and writes nothing', (patch) => {
    const { svc, store } = make()
    const before = structuredClone(store.get(SETTINGS_KEY))
    const cb = vi.fn()
    svc.onChange(cb)
    expect(codeOf(() => svc.update(patch as never))).toBe('SETTINGS_INVALID')
    expect(store.get(SETTINGS_KEY)).toEqual(before)
    expect(cb).not.toHaveBeenCalled()
  })

  it('reports the offending field', () => {
    const { svc } = make()
    try { svc.update({ memoryMb: -5 }) } catch (e) { expect((e as LauncherError).params).toMatchObject({ field: 'memoryMb' }) }
  })

  it('enforces the machine memory limit (8 GB machine: max 6 GB)', () => {
    const { svc } = make(8)
    expect(svc.limits().maxMb).toBe(6144)
    expect(svc.update({ memoryMb: 6144 }).memoryMb).toBe(6144)
    expect(codeOf(() => svc.update({ memoryMb: 6145 }))).toBe('SETTINGS_INVALID')
  })

  it('checks a new game dir with assertGameDir and propagates GAME_DIR_FORBIDDEN, writing nothing', () => {
    const assertGameDir = (d: string) => { if (d.includes('minecraft')) throw new LauncherError('GAME_DIR_FORBIDDEN') }
    const { svc } = make(16, new MemoryStore(), { assertGameDir })
    expect(codeOf(() => svc.update({ gameDir: '/Users/kid/Library/Application Support/minecraft' }))).toBe('GAME_DIR_FORBIDDEN')
    expect(svc.get().gameDir).toBe(GAME)
    expect(svc.update({ gameDir: '/Users/kid/games' }).gameDir).toBe('/Users/kid/games')
  })

  it('does not run the game dir check when gameDir is not in the patch', () => {
    const assertGameDir = vi.fn()
    const { svc } = make(16, new MemoryStore(), { assertGameDir })
    svc.update({ showUnverified: true })
    expect(assertGameDir).not.toHaveBeenCalled()
  })

  it('keeps a copy of invalid stored settings and falls back to defaults (warning logged)', () => {
    const store = new MemoryStore()
    store.set(SETTINGS_KEY, { schemaVersion: 1, memoryMb: 'lots', secretNote: 'keep me' })
    const { svc, logger } = make(16, store)
    expect(svc.get().memoryMb).toBe(4096)
    expect(logger.entries.some((e) => e.level === 'warn')).toBe(true)
    const backupKey = (logger.entries.find((e) => e.level === 'warn')?.data as { backupKey: string }).backupKey
    expect(store.get(backupKey)).toMatchObject({ secretNote: 'keep me' })
  })

  it('clamps stored memory that exceeds this machine (settings moved to a smaller Mac)', () => {
    const store = new MemoryStore()
    make(32, store).svc.update({ memoryMb: 16384 })
    const { svc, logger } = make(8, store)
    expect(svc.get().memoryMb).toBe(6144)
    expect(logger.entries.some((e) => e.level === 'warn')).toBe(true)
  })
})
