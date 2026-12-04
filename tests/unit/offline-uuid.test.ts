import { describe, expect, it } from 'vitest'
import { offlineUuid } from '../../src/core/offlineUuid'

// Vectors produced by @xmcl/user `offline()`; Steve matches the well-known vanilla offline UUID.
const vectors: [string, string][] = [
  ['Steve', '5627dd98-e6be-3c21-b8a8-e92344183641'],
  ['steve', '53909932-f794-33c0-9329-948045a4c1ce'],
  ['SpikeDev', 'a6954007-e1dd-38a3-b95f-53761ae46dca'],
  ['_x_', 'fa7246b5-41db-3b84-837a-3c43e5cca127'],
  ['A1b2C3', 'b603aeda-2cbb-31d8-960b-7d8f5f9d72ba'],
  ['Notch', 'b50ad385-829d-3141-a216-7e7d7539ba7f'],
  ['abc', '3d5cec06-bd15-31fa-982f-5dac8c06f1c7'],
]

describe('offlineUuid', () => {
  it.each(vectors)('%s → %s', (name, uuid) => expect(offlineUuid(name)).toBe(uuid))
  it('is deterministic, case-sensitive and a v3 UUID', () => {
    expect(offlineUuid('Steve')).toBe(offlineUuid('Steve'))
    expect(offlineUuid('Steve')).not.toBe(offlineUuid('steve'))
    expect(offlineUuid('Anything')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})
