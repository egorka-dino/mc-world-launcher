import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import { createContainer } from '../../src/main/container'
import { SETTINGS_KEY } from '../../src/core/services/SettingsService'
import { defaultSettings } from '../../src/shared/settings'

function boot(gameDir?: (home: string) => string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mcwl-sec-')))
  const home = join(root, 'home')
  mkdirSync(join(home, 'Library', 'Application Support', 'minecraft'), { recursive: true })
  const userData = join(home, 'Library', 'Application Support', 'MC World Launcher')
  const store = new MemoryStore()
  const system = { platform: 'darwin' as const, arch: 'arm64' as const, totalMemoryMb: 16384 }
  if (gameDir) store.set(SETTINGS_KEY, { ...defaultSettings({ totalMemoryMb: 16384, gameDir: join(userData, 'game') }), profile: { username: 'Steve' }, gameDir: gameDir(home) }) // as if config.json was edited or imported
  const c = createContainer({ userDataDir: userData, home, appVersion: 't', system, store })
  return { c, home, userData, store }
}

describe('game folder is checked on every use, not only when saved (review finding 2)', () => {
  it('a config that already points at the official launcher folder gives GAME_DIR_FORBIDDEN and nothing is started', async () => {
    const { c } = boot((home) => join(home, 'Library', 'Application Support', 'minecraft'))
    await c.controller.refresh()
    await c.controller.settled()
    expect(c.controller.state()).toMatchObject({ kind: 'error', error: { code: 'GAME_DIR_FORBIDDEN' } })
    await c.controller.primary().catch(() => undefined)
    await c.controller.settled()
    expect(c.controller.state()).toMatchObject({ kind: 'error', error: { code: 'GAME_DIR_FORBIDDEN' } })
  })

  it('a symlink swapped in after the folder was accepted is caught at the next check', async () => {
    const { c, userData, home } = boot()
    const game = join(userData, 'game')
    mkdirSync(game, { recursive: true })
    await c.controller.refresh()
    await c.controller.settled()
    expect(c.controller.state().kind).not.toBe('error')
    symlinkSync(join(home, 'Library', 'Application Support', 'minecraft'), join(game, 'versions'), process.platform === 'win32' ? 'junction' : 'dir')
    await c.controller.refresh()
    await c.controller.settled()
    expect(c.controller.state()).toMatchObject({ kind: 'error', error: { code: 'GAME_DIR_FORBIDDEN' } })
  })
})

describe('custom Java approval is persisted and enforced end to end (review finding 1)', () => {
  it('settings.update refuses an unapproved path; after approveJava it is accepted and survives a new container', () => {
    const { c, store, userData, home } = boot()
    expect(() => c.settings.update({ java: { mode: 'custom', path: '/tmp/evil.sh' } })).toThrow()
    c.approveJava('/opt/jdk/bin/java')
    expect(c.settings.update({ java: { mode: 'custom', path: '/opt/jdk/bin/java' } }).java).toEqual({ mode: 'custom', path: '/opt/jdk/bin/java' })
    const again = createContainer({ userDataDir: userData, home, appVersion: 't', system: { platform: 'darwin', arch: 'arm64', totalMemoryMb: 16384 }, store })
    expect(() => again.settings.update({ java: { mode: 'custom', path: '/opt/jdk/bin/java' } })).not.toThrow()
    expect(() => again.settings.update({ java: { mode: 'custom', path: '/opt/other/bin/java' } })).toThrow()
  })
})
