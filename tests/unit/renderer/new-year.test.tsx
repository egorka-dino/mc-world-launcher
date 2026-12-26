import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isNewYear, useNewYear } from '@renderer/hooks/useNewYear'

const noResume = () => () => undefined

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('New Year decorations', () => {
  it.each([
    [new Date(2026, 11, 30, 23, 59, 59), false],
    [new Date(2026, 11, 31), true],
    [new Date(2027, 0, 1, 12), true],
    [new Date(2027, 0, 2, 23, 59, 59), true],
    [new Date(2027, 0, 3), false],
    [new Date(2027, 11, 31), true],
  ])('at local %s are active: %s', (date, active) => {
    expect(isNewYear(date)).toBe(active)
  })

  it.each([
    [new Date(2026, 11, 30, 23, 59, 59), false, true],
    [new Date(2027, 0, 2, 23, 59, 59), true, false],
  ])('updates while open at the midnight following %s', (date, before, after) => {
    vi.useFakeTimers()
    vi.setSystemTime(date)
    const { result } = renderHook(() => useNewYear(noResume, () => new Date()))
    expect(result.current).toBe(before)
    act(() => vi.advanceTimersByTime(999))
    expect(result.current).toBe(before)
    act(() => vi.advanceTimersByTime(1))
    expect(result.current).toBe(after)
  })

  it('reads the new local date immediately on resume without a timer firing', () => {
    let date = new Date(2027, 0, 2, 23, 53)
    let resume: () => void = () => undefined
    const off = vi.fn()
    const { result, unmount } = renderHook(() => useNewYear((refresh) => {
      resume = refresh
      return off
    }, () => date))
    expect(result.current).toBe(true)
    date = new Date(2027, 0, 3, 0, 10)
    act(() => resume())
    expect(result.current).toBe(false)
    unmount()
    expect(off).toHaveBeenCalled()
  })
})
