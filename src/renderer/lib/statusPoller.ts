/** How often the Servers panel asks for live player counts while the window is on screen. */
export const SERVER_STATUS_INTERVAL_MS = 30_000

export interface PollerEnv {
  /** The window is on screen (not minimized, not hidden). */
  isVisible(): boolean
  /** Called whenever visibility may have changed; returns an unsubscribe. */
  onVisibilityChange(cb: () => void): () => void
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  now(): number
}

export const documentPollerEnv = (): PollerEnv => ({
  isVisible: () => document.visibilityState === 'visible',
  onVisibilityChange: (cb) => {
    document.addEventListener('visibilitychange', cb)
    return () => document.removeEventListener('visibilitychange', cb)
  },
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
  now: () => Date.now(),
})

/**
 * Run `tick` now and then every `intervalMs` while the window is visible. Hidden or minimized: no requests at all; on
 * coming back, a tick runs at once if the last one is older than the interval. The next tick is scheduled only after the
 * previous one settles, so slow requests never pile up. A failing tick is ignored (the last values stay on screen).
 * Returns a stop function.
 */
export function startPolling(tick: () => Promise<unknown>, env: PollerEnv, intervalMs = SERVER_STATUS_INTERVAL_MS): () => void {
  let stopped = false
  let running = false
  let timer: unknown = null
  let lastTickAt = -Infinity

  const clear = () => {
    if (timer !== null) env.clearTimeout(timer)
    timer = null
  }
  const schedule = (ms: number) => {
    clear()
    timer = env.setTimeout(run, Math.max(0, ms))
  }
  async function run() {
    timer = null
    if (stopped || running || !env.isVisible()) return
    running = true
    lastTickAt = env.now()
    try {
      await tick()
    } catch {
      // Keep the last values quietly; the next round tries again.
    } finally {
      running = false
    }
    if (!stopped && env.isVisible()) schedule(intervalMs)
  }
  const onVisibility = () => {
    if (stopped) return
    if (!env.isVisible()) return clear()
    if (running) return
    schedule(lastTickAt + intervalMs - env.now())
  }

  const unsubscribe = env.onVisibilityChange(onVisibility)
  if (env.isVisible()) void run()
  return () => {
    stopped = true
    clear()
    unsubscribe()
  }
}
