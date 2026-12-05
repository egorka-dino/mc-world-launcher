import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { AccountProfile, AccountTokens, McWorldAccountApi } from '@core/ports'
import { LauncherError } from '@shared/errors'
import { usernameSchema } from '@shared/settings'
import { serverPlayerNamesSchema } from '@shared/servers'
import { createPkce, listenForCallback } from './loopback'

export const MC_WORLD_ORIGIN = 'https://mc-world.egorka.fun'
export const PLAYER_URL = `${MC_WORLD_ORIGIN}/player`
const CLIENT_ID = 'mc-world-launcher'
const SCOPE = 'launcher:profile'

export const accountProfileSchema = z.object({
  nickname: usernameSchema.nullable(),
  displayName: z.string().max(512),
  avatarUrl: z.url({ protocol: /^https$/ }).nullable(),
})

const tokenSchema = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192),
  expires_in: z.int().positive(),
})

const grantErrorSchema = z.object({ error: z.string() })

export class McWorldApi implements McWorldAccountApi {
  constructor(
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly request: typeof fetch = fetch,
  ) {}

  async authorize(signal: AbortSignal): Promise<AccountTokens> {
    const { verifier, challenge, state } = createPkce()
    const callback = await listenForCallback(state, MC_WORLD_ORIGIN)
    signal.addEventListener('abort', callback.close, { once: true })
    try {
      signal.throwIfAborted()
      const url = new URL('/oauth/authorize', MC_WORLD_ORIGIN)
      url.search = new URLSearchParams({
        response_type: 'code', client_id: CLIENT_ID, scope: SCOPE, redirect_uri: callback.redirectUri,
        code_challenge_method: 'S256', code_challenge: challenge, state,
      }).toString()
      const opening = this.openExternal(url.href).then(() => callback.result, () => {
        throw new LauncherError('ACCOUNT_LOGIN_FAILED')
      })
      const code = await Promise.race([callback.result, opening])
      if (!code) throw new LauncherError('CANCELLED')
      return await this.exchange({
        grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback.redirectUri,
      })
    } finally {
      signal.removeEventListener('abort', callback.close)
      callback.close()
    }
  }

  refresh(refreshToken: string): Promise<AccountTokens> {
    return this.exchange({ grant_type: 'refresh_token', refresh_token: refreshToken })
  }

  async revoke(refreshToken: string): Promise<void> {
    const response = await this.tokenRequest({ token: refreshToken, token_type_hint: 'refresh_token' })
    await response.body?.cancel()
    if (!response.ok) throw new LauncherError('ACCOUNT_LOGOUT_FAILED')
  }

  openProfile(): Promise<void> {
    return this.openExternal(PLAYER_URL).catch(() => { throw new LauncherError('ACCOUNT_LOGIN_FAILED') })
  }

  async me(token: string): Promise<AccountProfile> {
    return this.parse(accountProfileSchema, await this.bearerJson(await this.get('/api/launcher/me', token)))
  }

  accountKey(refreshToken: string): string | null {
    // MC World's provider uses "<URI-encoded user id>:<grant id>:<secret>".
    // Keep only a hash of the stable Google subject, never the ID or token itself.
    const parts = refreshToken.split(':')
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2] || !/^[A-Za-z0-9_-]{1,128}$/.test(parts[1])) return null
    try {
      const userId = decodeURIComponent(parts[0])
      return /^google:.+$/.test(userId) ? createHash('sha256').update(userId).digest('hex') : null
    } catch {
      return null
    }
  }

  async players(token: string, id: string) {
    const path = `/api/launcher/servers/${encodeURIComponent(id)}/players`
    const response = await this.get(path, token)
    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After')
      const seconds = Number(retryAfter)
      await response.body?.cancel()
      return { retryAfterMs: retryAfter && Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : 60_000 }
    }
    const result = this.parse(serverPlayerNamesSchema, await this.bearerJson(response))
    if (result.id !== id) throw new LauncherError('ACCOUNT_UNAVAILABLE')
    return { players: [...new Set(result.players)] }
  }

  private async exchange(fields: Record<string, string>): Promise<AccountTokens> {
    const response = await this.tokenRequest(fields)
    const data = await this.json(response)
    if (!response.ok) {
      const error = grantErrorSchema.safeParse(data)
      if (error.success && error.data.error === 'invalid_grant') {
        throw new LauncherError(fields['grant_type'] === 'refresh_token' ? 'ACCOUNT_REAUTH_REQUIRED' : 'ACCOUNT_LOGIN_FAILED')
      }
      throw new LauncherError('ACCOUNT_UNAVAILABLE')
    }
    return this.parse(tokenSchema, data)
  }

  private get(path: string, token: string): Promise<Response> {
    return this.fetch(path, { headers: { Authorization: `Bearer ${token}` } })
  }

  private async bearerJson(response: Response): Promise<unknown> {
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
      throw new LauncherError('ACCOUNT_UNAVAILABLE')
    }
    return this.json(response)
  }

  private tokenRequest(fields: Record<string, string>): Promise<Response> {
    return this.fetch('/oauth/token', { method: 'POST', body: new URLSearchParams({ client_id: CLIENT_ID, ...fields }) })
  }

  private async fetch(path: string, init: RequestInit): Promise<Response> {
    try {
      return await this.request(new URL(path, MC_WORLD_ORIGIN), {
        ...init, redirect: 'error', signal: AbortSignal.timeout(8000),
      })
    } catch {
      throw new LauncherError('ACCOUNT_UNAVAILABLE')
    }
  }

  private async json(response: Response): Promise<unknown> {
    try {
      return await response.json() as unknown
    } catch {
      // Invalid JSON and network failures can include response fragments. Keep them out of IPC and logs.
      throw new LauncherError('ACCOUNT_UNAVAILABLE')
    }
  }

  private parse<T>(schema: z.ZodType<T>, data: unknown): T {
    const parsed = schema.safeParse(data)
    if (!parsed.success) throw new LauncherError('ACCOUNT_UNAVAILABLE')
    return parsed.data
  }
}
