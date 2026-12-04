import { SERVERS_URL, serverStatusSchema } from '@shared/servers'
import type { ServerStatusSnapshot } from '@shared/servers'
import type { ServerWakeSource, WakeReply } from '@core/services/waitForServer'
import { SERVERS_TIMEOUT_MS } from './serverList'

const WAKE_RETRY_DEFAULT_MS = 15_000
const wakeReplySchema = serverStatusSchema.omit({ players: true })

export class HttpServerWakeSource implements ServerWakeSource {
  constructor(private readonly url = SERVERS_URL, private readonly fetchImpl = fetch) {}

  async status(id: string, signal: AbortSignal): Promise<ServerStatusSnapshot> {
    const response = await this.request(id, 'status', 'GET', signal)
    if (!response.ok) throw new Error(`Status returned HTTP ${response.status}`)
    const snapshot = serverStatusSchema.parse(await response.json())
    if (snapshot.id !== id) throw new Error('Status returned a different server')
    return snapshot
  }

  async wake(id: string, signal: AbortSignal): Promise<WakeReply> {
    const response = await this.request(id, 'wake', 'POST', signal)
    if (response.status === 429) {
      const header = response.headers.get('retry-after')?.trim()
      if (!header) return { retryAfterMs: WAKE_RETRY_DEFAULT_MS }
      const retryAfterMs = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
      return { retryAfterMs: Number.isNaN(retryAfterMs) ? WAKE_RETRY_DEFAULT_MS : Math.max(0, retryAfterMs) }
    }
    if (response.status !== 202) throw new Error(`Wake returned HTTP ${response.status}`)
    const reply = wakeReplySchema.parse(await response.json())
    if (reply.id !== id) throw new Error('Wake returned a different server')
    return reply
  }

  private request(id: string, action: 'status' | 'wake', method: 'GET' | 'POST', signal: AbortSignal): Promise<Response> {
    return this.fetchImpl(`${this.url.replace(/\/$/, '')}/${encodeURIComponent(id)}/${action}`, {
      method,
      signal: AbortSignal.any([signal, AbortSignal.timeout(SERVERS_TIMEOUT_MS)]),
      headers: { accept: 'application/json', 'cache-control': 'no-store' },
      redirect: 'error',
    })
  }
}
