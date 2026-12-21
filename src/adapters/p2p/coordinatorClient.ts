import { COORDINATOR_ERRORS } from '@shared/p2pProtocol'
import type { CoordinatorError, CreateRoomRequest, CreateRoomResponse, RoomInfo, TicketRequest, TicketResponse } from '@shared/p2pProtocol'
import { CoordinatorFailure } from '@core/services/FriendsService'
import type { CoordinatorApi } from '@core/services/FriendsService'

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
