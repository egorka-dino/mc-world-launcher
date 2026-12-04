import { describe, expect, it } from 'vitest'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import { ProfileServiceImpl } from '../../src/core/services/ProfileService'
import { SettingsServiceImpl } from '../../src/core/services/SettingsService'
import { LauncherError } from '../../src/shared/errors'
import { spyLogger, system } from '../helpers/testDeps'

const make = (store = new MemoryStore()) => {
  const settings = new SettingsServiceImpl({ store, system: system(16), defaultGameDir: '/g', logger: spyLogger() })
  return { settings, profile: new ProfileServiceImpl(settings) }
}

describe('ProfileService', () => {
  it('starts with no nickname', () => expect(make().profile.get()).toEqual({ username: '' }))

  it('stores a valid nickname inside settings', () => {
    const { settings, profile } = make()
    expect(profile.setUsername('Steve')).toEqual({ username: 'Steve' })
    expect(settings.get().profile.username).toBe('Steve')
  })

  it.each(['', 'ab', 'a'.repeat(17), 'a b', 'Игорь', 'Steve!'])('rejects %j with NICKNAME_INVALID and keeps the old one', (bad) => {
    const { profile } = make()
    profile.setUsername('Alex')
    expect(() => profile.setUsername(bad)).toThrow(LauncherError)
    try { profile.setUsername(bad) } catch (e) { expect((e as LauncherError).code).toBe('NICKNAME_INVALID') }
    expect(profile.get().username).toBe('Alex')
  })
})
