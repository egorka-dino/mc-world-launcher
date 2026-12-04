import { expect, it } from 'vitest'
import { formatMb, percentDone } from '@renderer/lib/format'

it('formats bytes in megabytes and keeps unknown progress indeterminate', () => {
  expect(formatMb(0)).toBe('0')
  expect(formatMb(9.4 * 1048576)).toBe('9,4')
  expect(formatMb(604 * 1048576)).toBe('604')
  expect(percentDone(0, 1000)).toBe(0)
  expect(percentDone(283, 600)).toBe(47)
  expect(percentDone(3000, 1000)).toBe(100)
  expect(percentDone(1000, null)).toBeUndefined()
  expect(percentDone(1000, 0)).toBeUndefined()
})
