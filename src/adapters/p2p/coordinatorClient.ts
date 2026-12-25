import { LauncherError } from '@shared/errors'
import { COORDINATOR_ERRORS } from '@shared/p2pProtocol'
import type { CoordinatorError, CreateRoomRequest, CreateRoomResponse, RoomInfo, TicketRequest, TicketResponse } from '@shared/p2pProtocol'
import { CoordinatorFailure } from '@core/services/FriendsService'
import type { CoordinatorApi } from '@core/services/FriendsService'
import type { LinkTicket } from '@core/services/LauncherLink'

/** REST side of the coordinator (the WebSocket side lives in the network window). */
export class HttpCoordinator implements CoordinatorApi {
  constructor(private readonly origin: string, private readonly fetchImpl: typeof fetch = fetch) {}

  private async call<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
    let res: Response
    try {
      res = await this.fetchImpl(`${this.origin}${path}`, {
        method,
        headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(10_000),
      })
    } catch {
      throw new CoordinatorFailure(0, 'network')
    }
    const json = (await res.json().catch(() => null)) as { error?: unknown } | null
    if (!res.ok) {
      const code = COORDINATOR_ERRORS.includes(json?.error as CoordinatorError) ? (json!.error as CoordinatorError) : 'network'
      throw new CoordinatorFailure(res.status, code)
    }
    return json as T
  }

  /**
   * A pass for the link with the site. Only the plain word of the site that the sign-in is over is thrown, so the caller renews the
   * token once; any other refusal (a guard in front of the site, an error on the way) is a matter of time and costs nobody the sign-in.
   */
  async linkTicket(token: string, device: string): Promise<LinkTicket> {
    const res = await this.fetchImpl(`${this.origin}/v1/link/tickets`, {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ device }), signal: AbortSignal.timeout(15_000),
    })
    const json = (await res.json().catch(() => null)) as { ticket?: unknown; error?: unknown } | null
    if (res.ok && typeof json?.ticket === 'string' && /^[a-f0-9]{64}\.[\w-]{16,128}$/.test(json.ticket)) return { ticket: json.ticket }
    if (res.status === 401 && json?.error === 'account_invalid') throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
    return { problem: res.status === 404 ? 'unsupported' : 'offline' }
  }

  createRoom(req: CreateRoomRequest): Promise<CreateRoomResponse> {
    return this.call('POST', '/v1/rooms', req)
  }
  info(code: string): Promise<RoomInfo> {
    return this.call('GET', `/v1/rooms/${code}`)
  }
  ticket(code: string, req: TicketRequest): Promise<TicketResponse> {
    return this.call('POST', `/v1/rooms/${code}/tickets`, req)
  }
  async remove(code: string, hostToken: string): Promise<void> {
    await this.call('DELETE', `/v1/rooms/${code}`, undefined, hostToken)
  }
}
