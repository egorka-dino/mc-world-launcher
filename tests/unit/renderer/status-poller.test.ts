import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SERVER_STATUS_INTERVAL_MS, startPolling } from '@renderer/lib/statusPoller'
import type { PollerEnv } from '@renderer/lib/statusPoller'

function fakeEnv(visible = true) {
  let isVisible = visible
  const listeners = new Set<() => void>()
  const env: PollerEnv = {
    isVisible: () => isVisible,
    onVisibilityChange: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
  }
  const setVisible = (v: boolean) => {
    isVisible = v
    for (const cb of [...listeners]) cb()
  }
  return { env, setVisible, listeners }
}

describe('server status polling', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('asks at once and then every 30 seconds while the window is visible', async () => {
    expect(SERVER_STATUS_INTERVAL_MS).toBe(30_000)
    const tick = vi.fn(async () => undefined)
    const stop = startPolling(tick, fakeEnv().env)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(tick).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tick).toHaveBeenCalledTimes(4)
    stop()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(tick).toHaveBeenCalledTimes(4)
  })

  it('makes no requests while hidden or minimized and catches up when shown again', async () => {
    const tick = vi.fn(async () => undefined)
    const { env, setVisible } = fakeEnv()
    startPolling(tick, env)
    await vi.advanceTimersByTimeAsync(10_000)
    setVisible(false)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(tick).toHaveBeenCalledTimes(1)
    setVisible(true) // the last answer is older than 30 s: ask right away
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(tick).toHaveBeenCalledTimes(3)
  })

  it('does not ask early when the window comes back within the interval', async () => {
    const tick = vi.fn(async () => undefined)
    const { env, setVisible } = fakeEnv()
    startPolling(tick, env)
    await vi.advanceTimersByTimeAsync(5_000)
    setVisible(false)
    setVisible(true)
    await vi.advanceTimersByTimeAsync(24_999)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(tick).toHaveBeenCalledTimes(2)
  })

  it('starts hidden without asking and begins once visible', async () => {
    const tick = vi.fn(async () => undefined)
    const { env, setVisible } = fakeEnv(false)
    startPolling(tick, env)
    await vi.advanceTimersByTimeAsync(90_000)
    expect(tick).not.toHaveBeenCalled()
    setVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledTimes(1)
  })

  it('keeps polling after a failed round and never overlaps a slow one', async () => {
    let calls = 0
    const tick = vi.fn(() => {
      calls++
      if (calls === 1) return Promise.reject(new Error('offline'))
      return new Promise((resolve) => setTimeout(resolve, 45_000)) // slower than the interval
    })
    const { env, setVisible } = fakeEnv()
    startPolling(tick, env)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(tick).toHaveBeenCalledTimes(2)
    setVisible(false)
    setVisible(true) // while the slow round is still running: no second request
    await vi.advanceTimersByTimeAsync(44_000)
    expect(tick).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000 + 30_000)
    expect(tick).toHaveBeenCalledTimes(3)
  })

  it('stops listening for visibility on stop', () => {
    const { env, listeners } = fakeEnv()
    const stop = startPolling(async () => undefined, env)
    expect(listeners.size).toBe(1)
    stop()
    expect(listeners.size).toBe(0)
  })
})
