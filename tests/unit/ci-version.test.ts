import semver from 'semver'
import { describe, expect, it } from 'vitest'
import { ciVersion } from '../../scripts/ci-version.mjs'
import { isNewer } from '../../src/main/update/feed'

describe('CI test build version', () => {
  const v = ciVersion('0.18.1', '40', '2196c91aa8e0f6c3b2d1')

  it('names the pull request and commit and is valid semver', () => {
    expect(v).toBe('0.18.2-pr40.g2196c91')
    expect(semver.valid(v)).toBe(v)
    expect(semver.valid(ciVersion('0.18.1', '40', '0123456789'))).not.toBeNull()
    expect(ciVersion('0.18.1', '', 'abcdef0123')).toBe('0.18.2-ci.gabcdef0')
  })

  it('the updater never takes it back to the release it came from (or older), and moves it to any later release', () => {
    for (const old of ['0.18.1', '0.18.0', '0.2.3']) expect(isNewer(old, v)).toBe(false)
    for (const next of ['0.18.2', '0.18.3', '0.19.0', '1.0.0']) expect(isNewer(next, v)).toBe(true)
  })

  it('refuses inputs that would give a misleading version', () => {
    expect(() => ciVersion('0.18.2-beta.1', '40', '2196c91')).toThrow()
    expect(() => ciVersion('0.18.1', '40', 'zz')).toThrow()
  })
})
