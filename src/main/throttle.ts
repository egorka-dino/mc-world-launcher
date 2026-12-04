import type { GameState } from '@shared/lifecycle'

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  now(): number
}
export const realTimers: Timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout), now: Date.now }

/**
 * `game:state` pushes: every state change goes out immediately except `installing` progress, which is limited to
 * `maxPerSecond` (default 10) with a trailing send so the last progress value is never lost. A non-installing state
 * always flushes at once and drops any pending progress.
 */
export function createStatePusher(send: (state: GameState) => void, timers: Timers = realTimers, maxPerSecond = 10): (state: GameState) => void {
  const gap = 1000 / maxPerSecond
  let lastProgressAt = -Infinity
  let pending: GameState | null = null
  let timer: unknown = null
  return (state) => {
    if (state.kind !== 'installing') {
      if (timer !== null) timers.clearTimeout(timer)
      timer = null
      pending = null
      lastProgressAt = -Infinity
      send(state)
      return
    }
    const now = timers.now()
    if (now - lastProgressAt >= gap) {
      lastProgressAt = now
      pending = null
      if (timer !== null) timers.clearTimeout(timer)
      timer = null
      send(state)
      return
    }
    pending = state
    if (timer === null) {
      timer = timers.setTimeout(() => {
        timer = null
        if (pending) {
          lastProgressAt = timers.now()
          const p = pending
          pending = null
          send(p)
        }
      }, gap - (now - lastProgressAt))
    }
  }
}

/** `game:log` pushes: lines are collected and sent as one batch at most every `intervalMs` (250 ms = 4 batches/s). */
export function createLogBatcher(send: (lines: string[]) => void, timers: Timers = realTimers, intervalMs = 250): { push(line: string): void; flush(): void } {
  let buf: string[] = []
  let timer: unknown = null
  const flush = (): void => {
    if (timer !== null) timers.clearTimeout(timer)
    timer = null
    if (buf.length > 0) {
      const out = buf
      buf = []
      send(out)
    }
  }
  return {
    push(line) {
      buf.push(line)
      if (timer === null) timer = timers.setTimeout(flush, intervalMs)
    },
    flush,
  }
}
