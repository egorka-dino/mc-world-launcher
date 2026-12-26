import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createConfStore } from '../../src/adapters/store/confStore'
import { SettingsServiceImpl } from '../../src/core/services/SettingsService'
import { ProfileServiceImpl } from '../../src/core/services/ProfileService'
import { spyLogger, system } from '../helpers/testDeps'

const boot = (dir: string, logger = spyLogger()) => {
  const store = createConfStore({ cwd: dir, logger })
  const settings = new SettingsServiceImpl({ store, system: system(16), defaultGameDir: '/g', logger })
  return { settings, profile: new ProfileServiceImpl(settings), logger }
}

describe('settings persistence (simulated restart)', () => {
  it('survives creating new service instances over the same directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcwl-cfg-'))
    const a = boot(dir)
    a.settings.update({ memoryMb: 6144, java: { mode: 'custom', path: '/x/bin/java' }, window: { width: 1200, height: 700, x: 10, y: 20 } })
    a.profile.setUsername('Steve')
    const b = boot(dir)
    expect(b.settings.get()).toMatchObject({ memoryMb: 6144, java: { mode: 'custom', path: '/x/bin/java' }, window: { width: 1200, height: 700, x: 10, y: 20 } })
    expect(b.profile.get().username).toBe('Steve')
    expect(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).settings.memoryMb).toBe(6144)
  })

  it('remembers the open tab of the servers panel; an unknown one becomes the first tab', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcwl-cfg-'))
    const { settings } = boot(dir)
    expect(settings.get().serversTab).toBe('world')
    settings.update({ serversTab: 'external' })
    expect(boot(dir).settings.get().serversTab).toBe('external')
    const file = join(dir, 'config.json')
    writeFileSync(file, readFileSync(file, 'utf8').replace('"external"', '"other"'))
    expect(boot(dir).settings.get()).toMatchObject({ serversTab: 'world', memoryMb: settings.get().memoryMb })
  })

  it('corrupt JSON → defaults, warning, and a config.corrupt-<ts>.json backup with the original bytes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcwl-cfg-'))
    writeFileSync(join(dir, 'config.json'), '{"settings": {"memoryMb": 8192, ')
    const { settings, logger } = boot(dir)
    expect(settings.get().memoryMb).toBe(4096)
    expect(logger.entries.some((e) => e.level === 'warn')).toBe(true)
    const backups = readdirSync(dir).filter((f) => /^config\.corrupt-\d+\.json$/.test(f))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dir, backups[0]!), 'utf8')).toBe('{"settings": {"memoryMb": 8192, ')
    expect(existsSync(join(dir, 'config.json'))).toBe(true)
  })
})
