import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeBridge } from '@renderer/dev/fakeBridge'
import { useGameState, useServers, useSession } from '@renderer/hooks/useLauncher'
import type { PollerEnv } from '@renderer/lib/statusPoller'

// A hook left mounted draws itself again after the end of the file, when there is no `window` any more.
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('unsubscribes from game and session events on unmount', async () => {
  const bridge = createFakeBridge().bridge
  const stopGame = vi.fn()
  const stopSession = vi.fn()
  bridge.on.gameState = vi.fn(() => stopGame)
  bridge.on.sessionChanged = vi.fn(() => stopSession)

  const hook = renderHook(() => ({ game: useGameState(bridge), session: useSession(bridge) }))
  await waitFor(() => expect(hook.result.current.session.session?.nickname).toBe('Steve'))
  expect(hook.result.current.game.game).toEqual({ kind: 'idle', install: 'missing' })
  hook.unmount()
  expect(stopGame).toHaveBeenCalledOnce()
  expect(stopSession).toHaveBeenCalledOnce()
})

it('accepts a lifecycle request before completing it and rejects duplicate starts', async () => {
  vi.useFakeTimers()
  try {
    const { bridge } = createFakeBridge()
    const seen = vi.fn()
    const stop = bridge.on.gameState(seen)
    await expect(bridge.game.primary()).resolves.toEqual({ ok: true, value: undefined })
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'installing' }))
    const before = await bridge.game.state()
    await expect(bridge.game.primary()).resolves.toMatchObject({
      ok: false,
      error: { code: 'ALREADY_RUNNING' },
    })
    await expect(bridge.game.install()).resolves.toMatchObject({
      ok: false,
      error: { code: 'ALREADY_RUNNING' },
    })
    await expect(bridge.game.state()).resolves.toEqual(before)
    await bridge.game.cancel()
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'checking' }))
    await vi.runAllTimersAsync()
    expect(seen).toHaveBeenLastCalledWith({ kind: 'idle', install: 'partial' })
    stop()
  } finally {
    vi.useRealTimers()
  }
})

it('mirrors IPC validation errors and treats game files without Java as partial', async () => {
  const { bridge, scenario } = createFakeBridge()
  await expect(bridge.session.setNickname('ab')).resolves.toMatchObject({
    ok: false,
    error: { code: 'INVALID_INPUT' },
  })
  await expect(bridge.java.validate('relative')).resolves.toMatchObject({
    ok: false,
    error: { code: 'INVALID_INPUT' },
  })
  await expect(bridge.diag.recentLog({ lines: 2001 })).resolves.toMatchObject({
    ok: false,
    error: { code: 'INVALID_INPUT' },
  })
  await expect(bridge.settings.update({ memoryMb: 16384 })).resolves.toMatchObject({
    ok: false,
    error: { code: 'SETTINGS_INVALID', params: { field: 'memoryMb', reason: expect.any(String) } },
  })
  scenario('java-missing')
  await expect(bridge.game.state()).resolves.toEqual({
    ok: true,
    value: { kind: 'idle', install: 'partial' },
  })
  await expect(bridge.java.detect()).resolves.toEqual({ ok: true, value: [] })
})

it('useServers asks for live player counts while visible and stops on unmount', async () => {
  vi.useFakeTimers()
  try {
    const bridge = createFakeBridge().bridge
    const refreshStatuses = vi.fn(async () => ({ ok: true as const, value: undefined }))
    bridge.servers.refreshStatuses = refreshStatuses
    let visible = true
    const listeners = new Set<() => void>()
    const env = (): PollerEnv => ({
      isVisible: () => visible,
      onVisibilityChange: (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
    })
    const hook = renderHook(() => useServers(bridge, env))
    expect(refreshStatuses).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(refreshStatuses).toHaveBeenCalledTimes(2)
    visible = false
    for (const cb of listeners) cb()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(refreshStatuses).toHaveBeenCalledTimes(2)
    hook.unmount()
    expect(listeners.size).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

describe('useAccountHead after a wardrobe change', () => {
  it('refetches the same head URL without the HTTP cache when the revision changes', async () => {
    const { useAccountHead } = await import('@renderer/hooks/useAccountHead')
    let served = 0
    const fetchHead = vi.fn(async () => ({ ok: true, headers: new Headers({ 'Content-Type': 'image/png' }), blob: async () => new Blob([new Uint8Array([++served])], { type: 'image/png' }) }))
    vi.stubGlobal('fetch', fetchHead)
    const account = { id: 'a1', nickname: 'Alex_99', displayName: 'Алекс', avatarUrl: null, needsLogin: false }
    const { result, rerender } = renderHook(({ revision }) => useAccountHead(account, revision), { initialProps: { revision: 0 } })
    await waitFor(() => expect(result.current).toBe('data:image/png;base64,AQ=='))
    expect(fetchHead).toHaveBeenCalledTimes(1)
    rerender({ revision: 1 })
    // The new head is on the screen: nothing of the hook is left to happen after the test.
    await waitFor(() => expect(result.current).toBe('data:image/png;base64,Ag=='))
    expect(fetchHead).toHaveBeenCalledTimes(2)
    expect(fetchHead.mock.calls[1]).toEqual(['https://mc-world.egorka.fun/api/skins/head/Alex_99.png?size=64', expect.objectContaining({ cache: 'no-store' })])
  })
})
