import { describe, expect, it, vi } from 'vitest'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import { offlineUuid } from '../../src/core/offlineUuid'
import { ProfileServiceImpl } from '../../src/core/services/ProfileService'
import { OFFLINE_ACCESS_TOKEN, SessionServiceImpl } from '../../src/core/services/SessionService'
import { SettingsServiceImpl } from '../../src/core/services/SettingsService'
import { spyLogger, system } from '../helpers/testDeps'

function make(store = new MemoryStore()) {
  const settings = new SettingsServiceImpl({ store, system: system(16), defaultGameDir: '/g', logger: spyLogger() })
  const profile = new ProfileServiceImpl(settings)
  return { session: new SessionServiceImpl(profile), profile, store }
}
const codeOf = (fn: () => unknown): unknown => { try { fn() } catch (e) { return (e as { code?: string }).code } return undefined }

describe('SessionService (offline)', () => {
  it('has no session before a nickname is set', async () => {
    const { session } = make()
    expect(session.get()).toEqual({ nickname: null, uuid: null })
    await expect(session.launchSession()).rejects.toMatchObject({ code: 'NICKNAME_REQUIRED' })
  })

  it.each(['Steve', '_x_', 'A1b2C3', 'abc', 'a'.repeat(16)])('accepts %s and derives the offline UUID', async (name) => {
    const { session } = make()
    expect(session.setNickname(name)).toEqual({ nickname: name, uuid: offlineUuid(name) })
    expect(await session.launchSession()).toEqual({ name, uuid: offlineUuid(name), accessToken: OFFLINE_ACCESS_TOKEN, userType: 'legacy' })
  })

  it.each(['', 'ab', 'a'.repeat(17), 'a b', 'Игорь', 'Steve!'])('rejects %j with NICKNAME_INVALID and persists nothing', (bad) => {
    const { session, profile } = make()
    session.setNickname('Alex')
    expect(codeOf(() => session.setNickname(bad))).toBe('NICKNAME_INVALID')
    expect(profile.get().username).toBe('Alex')
    expect(session.get().nickname).toBe('Alex')
  })

  it('the nickname survives a new service instance over the same store', () => {
    const store = new MemoryStore()
    make(store).session.setNickname('Steve')
    expect(make(store).session.get()).toEqual({ nickname: 'Steve', uuid: offlineUuid('Steve') })
  })

  it('onChange fires once per successful change and not on failures or after unsubscribe', () => {
    const { session } = make()
    const cb = vi.fn()
    const off = session.onChange(cb)
    session.setNickname('Steve')
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith({ nickname: 'Steve', uuid: offlineUuid('Steve') })
    expect(codeOf(() => session.setNickname('no'))).toBe('NICKNAME_INVALID')
    expect(cb).toHaveBeenCalledTimes(1)
    off()
    session.setNickname('Alex')
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('the placeholder token is not derived from the player', async () => {
    const { session } = make()
    session.setNickname('Steve')
    expect((await session.launchSession()).accessToken).toBe(OFFLINE_ACCESS_TOKEN)
    expect(OFFLINE_ACCESS_TOKEN).not.toContain('Steve')
  })
})
