import { describe, expect, it } from 'vitest'
import { readReleaseNotes } from '../../scripts/release-notes.mjs'

describe('release history', () => {
  it.each(['1.0.0', '1.0.1'])('skips the %s entry and keeps the previous releases intact', (version) => {
    const history = readReleaseNotes('CHANGELOG.md', version)
    expect(history).toEqual(readReleaseNotes('CHANGELOG.md', '0.23.2'))
    expect(history[0]?.version).toBe('0.23.2')
    expect(history.some(({ version }) => version.startsWith('1.'))).toBe(false)
  })

  it('still rejects missing notes for other versions', () => {
    expect(() => readReleaseNotes('CHANGELOG.md', '1.0.2')).toThrow('No changes for 1.0.2')
  })
})
