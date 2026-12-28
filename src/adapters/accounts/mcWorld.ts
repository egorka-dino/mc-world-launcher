import { createHash } from 'node:crypto'
import { z } from 'zod'
import { REQUEST_NOT_SENT } from '@core/ports'
import type { AccountProfile, AccountTokens, McWorldAccountApi, McWorldPluginsApi, McWorldWardrobeApi } from '@core/ports'
import { LauncherError } from '@shared/errors'
import { pluginSchema, pluginsReplySchema } from '@shared/plugins'
import type { Plugin } from '@shared/plugins'
import { usernameSchema } from '@shared/settings'
import { serverPlayerNamesSchema } from '@shared/servers'
import {
  parseWardrobeItems, pngSize, WARDROBE_PAGE_SIZE, WARDROBE_TEXTURE_MAX_BYTES, wardrobeErrorSchema, wardrobeListSchema,
  wardrobeStateSchema,
} from '@shared/wardrobe'
import type { WardrobeKind, WardrobePage, WardrobeSelection } from '@shared/wardrobe'
import { readLimited } from '../http/readLimited'
import { createPkce, listenForCallback } from './loopback'

export const MC_WORLD_ORIGIN = 'https://mc-world.egorka.fun'
export const PLAYER_URL = `${MC_WORLD_ORIGIN}/player`
const CLIENT_ID = 'mc-world-launcher'
/** Network errors raised before any byte of the request left the machine (Node fetch puts them in `cause`). */
const NOT_SENT_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL',
  'UND_ERR_CONNECT_TIMEOUT',
])

/** True when the fetch failure shows the connection was never made: every underlying error has a connect-phase code. */
export function failedBeforeSending(error: unknown): boolean {
  const cause = (error as { cause?: unknown } | null)?.cause
  const causes = cause instanceof AggregateError ? cause.errors as unknown[] : [cause]
  return causes.length > 0 && causes.every((item) => {
    const code = (item as { code?: unknown } | null)?.code
    return typeof code === 'string' && NOT_SENT_CODES.has(code)
  })
}
/** Everything the launcher uses, in one consent on the site. A refreshed grant keeps the scope it was given. */
const SCOPE = 'launcher:profile launcher:wardrobe'

export const accountProfileSchema = z.object({
  nickname: usernameSchema.nullable(),
  displayName: z.string().max(512),
  avatarUrl: z.url({ protocol: /^https$/ }).nullable(),
})

const tokenSchema = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192),
  expires_in: z.int().positive(),
  scope: z.string().max(1024).optional(),
})

const grantErrorSchema = z.object({ error: z.string() })

/** A big file over a slow line may take minutes; it is given up only when nothing comes at all, or after a very long time. */
class Quiet {
  private readonly stop = new AbortController()
  private readonly whole: ReturnType<typeof setTimeout>
  private silence: ReturnType<typeof setTimeout> | undefined
  readonly signal = this.stop.signal
  constructor(private readonly quietMs: number, mostMs: number) {
    this.whole = setTimeout(() => this.stop.abort(), mostMs)
    this.heard()
  }
  readonly heard = (): void => {
    clearTimeout(this.silence)
    this.silence = setTimeout(() => this.stop.abort(), this.quietMs)
  }
  end(): void {
    clearTimeout(this.whole)
    clearTimeout(this.silence)
  }
}

export class McWorldApi implements McWorldAccountApi, McWorldWardrobeApi, McWorldPluginsApi {
  constructor(
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly request: typeof fetch = fetch,
    /** The site. Only a local test build (`--mode e2e`) passes another origin, a mock on 127.0.0.1. */
    private readonly origin: string = MC_WORLD_ORIGIN,
    private readonly fileWait = { quietMs: 20_000, mostMs: 10 * 60_000 },
  ) {}

  async authorize(signal: AbortSignal): Promise<AccountTokens> {
    const { verifier, challenge, state } = createPkce()
    const callback = await listenForCallback(state, this.origin)
    signal.addEventListener('abort', callback.close, { once: true })
    try {
      signal.throwIfAborted()
      const url = new URL('/oauth/authorize', this.origin)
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
    return this.openExternal(new URL('/player', this.origin).href).catch(() => { throw new LauncherError('ACCOUNT_LOGIN_FAILED') })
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

  /** A file the site prepared for an own server of this account; the caller knows its size and hash from the action. */
  async serverFile(token: string, file: { sha256: string; size: number }): Promise<Buffer> {
    const quiet = new Quiet(this.fileWait.quietMs, this.fileWait.mostMs)
    try {
      return await this.readServerFile(token, file, quiet)
    } finally {
      quiet.end()
    }
  }

  private async readServerFile(token: string, file: { sha256: string; size: number }, quiet: Quiet): Promise<Buffer> {
    const response = await this.fetch(`/api/launcher/server-files/${file.sha256}`, { headers: { Authorization: `Bearer ${token}` } }, quiet.signal)
    if (response.status === 401) {
      const said = await response.json().catch(() => null) as { error?: unknown } | null
      if (said?.error === 'invalid_token') throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
      throw new LauncherError('ACCOUNT_UNAVAILABLE', { details: 'server file HTTP 401' })
    }
    if (!response.ok) { await response.body?.cancel(); throw new LauncherError('DOWNLOAD_FAILED', { details: `server file HTTP ${response.status}` }) }
    const bytes = Buffer.from(await this.limitedBody(response, file.size, quiet.heard))
    if (bytes.length !== file.size || createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new LauncherError('CHECKSUM_MISMATCH', { details: 'server file' })
    return bytes
  }

  async wardrobeList<K extends WardrobeKind>(token: string, kind: K, cursor: string | null): Promise<Omit<WardrobePage<K>, 'accountId'>> {
    const query = new URLSearchParams({ limit: String(WARDROBE_PAGE_SIZE) })
    if (cursor !== null) query.set('cursor', cursor)
    const response = await this.get(`/api/launcher/wardrobe/${kind}?${query.toString()}`, token)
    if (!response.ok) await this.wardrobeFailure(response)
    const page = this.parse(wardrobeListSchema, await this.json(response))
    return { kind, hasProfile: page.hasProfile, activeId: page.activeId, items: parseWardrobeItems(kind, page.items), nextCursor: page.nextCursor }
  }

  async wardrobeTexture(token: string, kind: WardrobeKind, id: string): Promise<{ png: Uint8Array; width: number; height: number }> {
    const response = await this.get(`/api/launcher/wardrobe/${kind}?${new URLSearchParams({ id }).toString()}`, token)
    if (!response.ok) await this.wardrobeFailure(response, 'WARDROBE_ITEM_MISSING')
    if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'image/png') {
      await response.body?.cancel()
      throw new LauncherError('ACCOUNT_UNAVAILABLE', { details: 'wardrobe texture is not image/png' })
    }
    const png = await this.limitedBody(response, WARDROBE_TEXTURE_MAX_BYTES)
    const size = pngSize(png)
    if (!size) throw new LauncherError('ACCOUNT_UNAVAILABLE', { details: 'wardrobe texture is not a PNG' })
    return { png, ...size }
  }

  async wardrobeSelect(token: string, kind: WardrobeKind, id: string | null, previousId: string | null): Promise<Omit<WardrobeSelection, 'accountId'>> {
    const response = await this.fetch(`/api/launcher/wardrobe/${kind}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, previousId }),
    })
    if (response.ok) return { kind, outcome: 'applied', state: this.parse(wardrobeStateSchema, await this.json(response)) }
    if (response.status === 404) {
      await response.body?.cancel()
      return { kind, outcome: 'missing', state: null }
    }
    if (response.status === 409) {
      const body = await this.json(response)
      const error = wardrobeErrorSchema.safeParse(body)
      const state = wardrobeStateSchema.safeParse(body)
      if (error.success && state.success && (error.data.error === 'selection_conflict' || error.data.error === 'profile_required')) {
        return { kind, outcome: error.data.error === 'profile_required' ? 'profileRequired' : 'conflict', state: state.data }
      }
      throw new LauncherError('ACCOUNT_UNAVAILABLE', { details: 'unexpected wardrobe conflict reply' })
    }
    return this.wardrobeFailure(response)
  }

  async features(token: string): Promise<string[]> {
    const { features } = this.parse(z.object({ features: z.array(z.string()) }), await this.bearerJson(await this.get('/api/launcher/features', token)))
    return features
  }

  async plugins(token: string, place: { minecraft: string; side: 'client' | 'server' }): Promise<Plugin[]> {
    const { plugins } = this.parse(pluginsReplySchema, await this.pluginJson(await this.get(`/api/launcher/plugins?${new URLSearchParams(place)}`, token)))
    return plugins.map((plugin) => this.withPictures(plugin))
  }

  async plugin(token: string, slug: string): Promise<Plugin> {
    return this.withPictures(this.parse(pluginSchema, await this.pluginJson(await this.get(`/api/launcher/plugins/${encodeURIComponent(slug)}`, token))))
  }

  /** The same 404 for a guest, an account without the feature and an unknown plugin. */
  private async pluginJson(response: Response): Promise<unknown> {
    if (!response.ok) {
      await response.body?.cancel()
      throw new LauncherError(response.status === 404 ? 'MOD_UNAVAILABLE' : 'ACCOUNT_UNAVAILABLE', { details: `plugins HTTP ${response.status}` })
    }
    try {
      return JSON.parse(Buffer.from(await readLimited(response, 16 * 1024 * 1024)).toString('utf8')) as unknown
    } catch {
      // The reply carries keys of pictures: nothing of it goes further.
      throw new LauncherError('ACCOUNT_UNAVAILABLE', { details: 'plugins reply' })
    }
  }

  /** Pictures only from the site itself. */
  private withPictures(plugin: Plugin): Plugin {
    const own = (value: string | null): string | null => {
      if (value === null || !URL.canParse(value)) return null
      const url = new URL(value)
      return url.origin === this.origin && url.pathname.startsWith('/api/plugins/images/') && !url.username && !url.password ? url.href : null
    }
    return { ...plugin, icon: own(plugin.icon), cover: own(plugin.cover), gallery: plugin.gallery.flatMap(({ url, alt }) => { const picture = own(url); return picture ? [{ url: picture, alt }] : [] }) }
  }

  /** 401 rotates the access token once (McWorldAccounts.authorized); 403 means this grant predates wardrobe consent. */
  private async wardrobeFailure(response: Response, notFound: 'WARDROBE_ITEM_MISSING' | 'ACCOUNT_UNAVAILABLE' = 'ACCOUNT_UNAVAILABLE'): Promise<never> {
    let code = ''
    try {
      const parsed = wardrobeErrorSchema.safeParse(await response.json())
      if (parsed.success) code = parsed.data.error
    } catch {
      // The status decides; a body that is not JSON adds nothing.
    }
    const details = `wardrobe HTTP ${response.status}${code ? ` ${code}` : ''}`
    if (response.status === 401) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED', { details })
    // A grant from before the sign-in asked for the wardrobe: the next sign-in gets the full scope.
    if (response.status === 403) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED', { details })
    if (response.status === 404) throw new LauncherError(notFound, { details })
    throw new LauncherError('ACCOUNT_UNAVAILABLE', { details })
  }

  private async limitedBody(response: Response, limit: number, onChunk?: () => void): Promise<Uint8Array> {
    const declared = Number(response.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > limit) {
      await response.body?.cancel()
      throw new LauncherError('ACCOUNT_UNAVAILABLE', { details: 'wardrobe texture is too large' })
    }
    const reader = response.body?.getReader()
    if (!reader) throw new LauncherError('ACCOUNT_UNAVAILABLE')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        onChunk?.()
        size += value.byteLength
        if (size > limit) {
          await reader.cancel()
          throw new LauncherError('ACCOUNT_UNAVAILABLE', { details: 'wardrobe texture is too large' })
        }
        chunks.push(value)
      }
    } catch (e) {
      if (e instanceof LauncherError) throw e
      throw new LauncherError('ACCOUNT_UNAVAILABLE')
    }
    const out = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }
    return out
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

  private async fetch(path: string, init: RequestInit, signal: AbortSignal = AbortSignal.timeout(8000)): Promise<Response> {
    try {
      return await this.request(new URL(path, this.origin), {
        ...init, redirect: 'error', signal,
      })
    } catch (e) {
      throw new LauncherError('ACCOUNT_UNAVAILABLE', failedBeforeSending(e) ? { details: REQUEST_NOT_SENT } : {})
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
