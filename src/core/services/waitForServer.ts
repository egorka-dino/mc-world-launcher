import type { ServerStatus, ServerStatusSnapshot } from '@shared/servers'

export const SERVER_WAKE_TIMEOUT_MS = 180_000
const POLL_INTERVAL_MS = 3000
export type WakeReply = { status: ServerStatus } | { retryAfterMs: number }
export type ServerWakeResult = 'online' | 'timeout' | 'cancelled' | 'fallback'

export interface ServerWakeSource {
  status(id: string, signal: AbortSignal): Promise<ServerStatusSnapshot>
  wake(id: string, signal: AbortSignal): Promise<WakeReply>
}

function pause(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, POLL_INTERVAL_MS)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** Rate limits delay another POST; GET keeps checking whether someone else got the server online. */
export async function waitForServer(
  source: ServerWakeSource,
  id: string,
  checkFirst: boolean,
  cancel: AbortSignal,
  onStatus: (snapshot: ServerStatusSnapshot) => void,
  now: () => number,
  onUnavailable: (error: unknown) => void,
): Promise<ServerWakeResult> {
  const deadline = now() + SERVER_WAKE_TIMEOUT_MS
  const timeout = new AbortController()
  const signal = AbortSignal.any([cancel, timeout.signal])
  const timer = setTimeout(() => timeout.abort(), SERVER_WAKE_TIMEOUT_MS)
  let wakeNeeded = true
  let retryAfter = 0

  async function wake() {
    const reply = await source.wake(id, signal)
    if ('retryAfterMs' in reply) retryAfter = now() + reply.retryAfterMs
    else wakeNeeded = reply.status === 'stopping'
  }

  try {
    signal.throwIfAborted()
    if (!checkFirst) {
      await wake()
      await pause(signal)
    }
    while (now() < deadline) {
      signal.throwIfAborted()
      const snapshot = await source.status(id, signal)
      signal.throwIfAborted()
      if (now() >= deadline) break
      onStatus(snapshot)
      if (snapshot.status === 'online') return 'online'
      if (snapshot.status === 'stopping') wakeNeeded = true
      if (wakeNeeded && now() >= retryAfter && (checkFirst || snapshot.status === 'offline' || snapshot.status === 'unknown')) {
        await wake()
      }
      checkFirst = false
      await pause(signal)
    }
  } catch (error) {
    if (!signal.aborted && now() < deadline) {
      onUnavailable(error)
      return 'fallback'
    }
  } finally {
    clearTimeout(timer)
  }
  return cancel.aborted ? 'cancelled' : 'timeout'
}
