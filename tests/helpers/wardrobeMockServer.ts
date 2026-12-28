import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { paintCape, paintSkin } from './skinArt'
import { PluginSite } from './pluginSite'

/**
 * A local stand-in for the MC World site with the launcher contract (sign-in, `/api/launcher/me` and the wardrobe), for
 * tests and for running the launcher before the real API is deployed (`pnpm exec tsx scripts/wardrobe-mock.ts`).
 *
 * The authorization page approves at once and redirects to the launcher's loopback callback, as if the player pressed
 * «Разрешить». `config` decides who approves (another account, a denial) and which failures to inject.
 */
export interface MockAccount {
  subject: string
  nickname: string | null
  displayName: string
}

interface Skin { id: string; name: string; model: 'classic' | 'slim'; png: Buffer; width: number; height: number; revision: number; createdAt: string; updatedAt: string }
interface Cape { id: string; name: string; elytra: boolean; png: Buffer; revision: number; createdAt: string; updatedAt: string }
interface Wardrobe { skins: Skin[]; capes: Cape[]; activeSkin: string | null; activeCape: string | null }
interface Grant { subject: string; scope: string[]; id: string }

export interface MockConfig {
  /** Account that signs in on the next authorization page (defaults to the first account). */
  subject: string
  /** The next authorization page is cancelled by the player. */
  deny: boolean
  /** Wardrobe requests answer 503 (site unavailable). */
  unavailable: boolean
  /** Artificial latency for wardrobe requests, ms. */
  delayMs: number
  /** The next authorization grants only the profile, like a sign-in made by a launcher before 0.18.1. */
  profileOnly?: boolean
}

const PNG = 'image/png'

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }).end(JSON.stringify(body))
}

async function body(req: IncomingMessage, limit = 16_384): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new RangeError('too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function stamp(minutesAgo: number): string {
  return new Date(Date.UTC(2026, 11, 5, 12, 0) - minutesAgo * 60_000).toISOString()
}

/** A collection with enough skins for two pages, a slim and a legacy skin, and capes with and without elytra. */
export function sampleWardrobe(): Wardrobe {
  const palettes = [
    { name: 'Лесной следопыт', model: 'classic' as const, legacy: false, palette: { skin: '#c99a6e', hair: '#3b2a1d', eyes: '#2f6b3a', shirt: '#3f7f4a', accent: '#d9c36a', pants: '#4a3b2a', shoes: '#2a2420', hood: '#2f5f3a' } },
    { name: 'Закат', model: 'slim' as const, legacy: false, palette: { skin: '#e0b48c', hair: '#c9772e', eyes: '#3d7a3a', shirt: '#7a3fb0', accent: '#f0f0f0', pants: '#2f3b4c', shoes: '#1d1d22', jacket: '#3a2a55' } },
    { name: 'Старый шахтёр', model: 'classic' as const, legacy: true, palette: { skin: '#b9875c', hair: '#2b2b2b', eyes: '#3a5fa0', shirt: '#8a6a3a', accent: '#d0b04a', pants: '#3a3f55', shoes: '#262626', hood: '#d8b02a' } },
    { name: 'Ледяной', model: 'slim' as const, legacy: false, palette: { skin: '#f0d0b0', hair: '#e8f4ff', eyes: '#3fa0d0', shirt: '#6fb7e0', accent: '#ffffff', pants: '#3a5f80', shoes: '#22374a' } },
  ]
  const skins: Skin[] = []
  for (let i = 0; i < 23; i++) {
    const base = palettes[i % palettes.length]!
    const tex = paintSkin(base.palette, base.model, base.legacy)
    skins.push({
      id: randomUUID(), name: i < palettes.length ? base.name : `${base.name} ${Math.floor(i / palettes.length) + 1}`,
      model: base.model, png: tex.png(), width: 64, height: base.legacy ? 32 : 64, revision: 1,
      createdAt: stamp(1000 + i), updatedAt: stamp(i * 3),
    })
  }
  const capes: Cape[] = [
    { name: 'Пламя', elytra: true, palette: { base: '#b8352f', edge: '#5e1714', emblem: '#f2c94c' } },
    { name: 'Глубина', elytra: false, palette: { base: '#24508a', edge: '#0f2442', emblem: '#9fd8ff' } },
  ].map((item, i) => ({ id: randomUUID(), name: item.name, elytra: item.elytra, png: paintCape(item.palette).png(), revision: 1, createdAt: stamp(500 + i), updatedAt: stamp(10 + i) }))
  return { skins, capes, activeSkin: skins[0]!.id, activeCape: null }
}

export async function startWardrobeMock(options: { accounts?: MockAccount[]; port?: number } = {}) {
  const accounts = options.accounts ?? [
    { subject: 'mock-alex', nickname: 'Alex_99', displayName: 'Алекс' },
    { subject: 'mock-sasha', nickname: 'RedstoneCat', displayName: 'Саша' },
  ]
  const wardrobes = new Map(accounts.map((account) => [account.subject, sampleWardrobe()]))
  const profiles = new Map(accounts.map((account) => [account.subject, account.nickname !== null]))
  const config: MockConfig = { subject: accounts[0]!.subject, deny: false, unavailable: false, delayMs: 0 }
  const codes = new Map<string, Grant & { redirectUri: string }>()
  const access = new Map<string, Grant>()
  const refresh = new Map<string, Grant>()
  const log: string[] = []
  const plugins = new PluginSite()
  let origin = ''

  const issue = (grant: Grant) => {
    const subject = encodeURIComponent(`google:${grant.subject}`)
    const accessToken = `${subject}:${grant.id}:a${randomBytes(12).toString('hex')}`
    const refreshToken = `${subject}:${grant.id}:r${randomBytes(12).toString('hex')}`
    access.set(accessToken, grant)
    refresh.set(refreshToken, grant)
    return { access_token: accessToken, refresh_token: refreshToken, expires_in: 900, token_type: 'bearer', scope: grant.scope.join(' ') }
  }

  const tokenOf = (req: IncomingMessage) => access.get(req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? '')

  function bearer(req: IncomingMessage, res: ServerResponse, scope: string): Grant | null {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
    const grant = token ? access.get(token) : undefined
    if (!grant) {
      json(res, 401, { error: 'invalid_token' }, { 'WWW-Authenticate': 'Bearer realm="MC World"' })
      return null
    }
    if (!grant.scope.includes(scope)) {
      json(res, 403, { error: 'insufficient_scope' }, { 'WWW-Authenticate': `Bearer realm="MC World", error="insufficient_scope", scope="${scope}"` })
      return null
    }
    return grant
  }

  async function wardrobe(req: IncomingMessage, res: ServerResponse, url: URL, kind: string) {
    const grant = bearer(req, res, 'launcher:wardrobe')
    if (!grant) return
    if (kind !== 'skins' && kind !== 'capes') return json(res, 404, { error: 'not_found' })
    if (config.delayMs) await new Promise((resolve) => setTimeout(resolve, config.delayMs))
    if (config.unavailable) return json(res, 503, { error: 'temporarily_unavailable' })
    const data = wardrobes.get(grant.subject)!
    const hasProfile = profiles.get(grant.subject) ?? false
    const activeId = kind === 'skins' ? data.activeSkin : data.activeCape
    if (req.method === 'PUT') {
      if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') return json(res, 415, { error: 'unsupported_media_type' })
      let parsed: { id?: unknown; previousId?: unknown }
      try {
        parsed = JSON.parse(await body(req, 4096)) as typeof parsed
      } catch (e) {
        return json(res, e instanceof RangeError ? 413 : 400, { error: e instanceof RangeError ? 'request_too_large' : 'invalid_request' })
      }
      const uuid = (value: unknown) => value === null || (typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value))
      if (!uuid(parsed.id) || !uuid(parsed.previousId) || Object.keys(parsed).some((key) => key !== 'id' && key !== 'previousId')) {
        return json(res, 400, { error: 'invalid_request' })
      }
      const id = parsed.id as string | null
      const list: { id: string }[] = kind === 'skins' ? data.skins : data.capes
      if (id !== null && !list.some((item) => item.id === id)) return json(res, 404, { error: 'not_found' })
      if (!hasProfile) return json(res, 409, { error: 'profile_required', hasProfile, activeId })
      if (parsed.previousId !== activeId) return json(res, 409, { error: 'selection_conflict', hasProfile, activeId })
      if (kind === 'skins') data.activeSkin = id
      else data.activeCape = id
      log.push(`PUT ${kind} ${grant.subject} ${String(id)}`)
      return json(res, 200, { hasProfile, activeId: id })
    }
    const id = url.searchParams.get('id')
    if (id !== null) {
      const item = (kind === 'skins' ? data.skins : data.capes).find((entry) => entry.id === id)
      if (!item) return json(res, 404, { error: 'not_found' })
      res.writeHead(200, { 'Content-Type': PNG, 'X-Content-Type-Options': 'nosniff', 'Content-Length': String(item.png.length) }).end(item.png)
      return
    }
    const limitText = url.searchParams.get('limit') ?? '20'
    const limit = Number(limitText)
    if (!/^\d{1,2}$/.test(limitText) || limit < 1 || limit > 50) return json(res, 400, { error: 'invalid_request' })
    const cursor = url.searchParams.get('cursor')
    const sorted = [...(kind === 'skins' ? data.skins : data.capes)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
    let start = 0
    if (cursor !== null) {
      const [updatedAt, after] = Buffer.from(cursor, 'base64url').toString('utf8').split('/')
      start = sorted.findIndex((item) => item.updatedAt === updatedAt && item.id === after) + 1
      if (start === 0) return json(res, 400, { error: 'invalid_request' })
    }
    const page = sorted.slice(start, start + limit)
    const last = page.at(-1)
    const nextCursor = start + limit < sorted.length && last ? Buffer.from(`${last.updatedAt}/${last.id}`).toString('base64url') : null
    const items = page.map((item) => 'model' in item
      ? { id: item.id, name: item.name, width: item.width, height: item.height, revision: item.revision, createdAt: item.createdAt, updatedAt: item.updatedAt, model: item.model }
      : { id: item.id, name: item.name, width: 64, height: 32, revision: item.revision, createdAt: item.createdAt, updatedAt: item.updatedAt, elytra: item.elytra })
    return json(res, 200, { hasProfile, activeId, items, nextCursor })
  }

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', origin)
      log.push(`${req.method} ${url.pathname}`)
      if (req.method === 'GET' && url.pathname === '/oauth/authorize') {
        const redirect = new URL(url.searchParams.get('redirect_uri') ?? '')
        if (redirect.hostname !== '127.0.0.1' || url.searchParams.get('client_id') !== 'mc-world-launcher' || url.searchParams.get('code_challenge_method') !== 'S256') {
          return json(res, 400, { error: 'invalid_request' })
        }
        const state = url.searchParams.get('state') ?? ''
        if (config.deny) {
          config.deny = false
          redirect.search = new URLSearchParams({ error: 'access_denied', state }).toString()
        } else {
          const code = randomBytes(16).toString('hex')
          const scope = config.profileOnly
            ? ['launcher:profile']
            : [...new Set(['launcher:profile', ...(url.searchParams.get('scope') ?? '').split(' ').filter(Boolean)])]
          config.profileOnly = false
          codes.set(code, { subject: config.subject, scope, id: randomBytes(6).toString('hex'), redirectUri: redirect.origin + redirect.pathname })
          redirect.search = new URLSearchParams({ code, state, iss: origin }).toString()
        }
        res.writeHead(302, { Location: redirect.href }).end()
        return
      }
      if (req.method === 'POST' && url.pathname === '/oauth/token') {
        const form = new URLSearchParams(await body(req))
        if (form.has('token')) {
          refresh.delete(form.get('token')!)
          return json(res, 200, {})
        }
        if (form.get('grant_type') === 'authorization_code') {
          const grant = codes.get(form.get('code') ?? '')
          codes.delete(form.get('code') ?? '')
          if (!grant || grant.redirectUri !== form.get('redirect_uri')) return json(res, 400, { error: 'invalid_grant' })
          return json(res, 200, issue({ subject: grant.subject, scope: grant.scope, id: grant.id }))
        }
        if (form.get('grant_type') === 'refresh_token') {
          const grant = refresh.get(form.get('refresh_token') ?? '')
          if (!grant) return json(res, 400, { error: 'invalid_grant' })
          refresh.delete(form.get('refresh_token')!)
          // A refreshed grant keeps its scope: an old sign-in never gains the wardrobe this way.
          return json(res, 200, issue(grant))
        }
        return json(res, 400, { error: 'unsupported_grant_type' })
      }
      if (req.method === 'GET' && url.pathname === '/api/launcher/me') {
        const grant = bearer(req, res, 'launcher:profile')
        if (!grant) return
        const account = accounts.find((item) => item.subject === grant.subject)!
        return json(res, 200, { nickname: account.nickname, displayName: account.displayName, avatarUrl: null })
      }
      if (req.method === 'GET' && await plugins.answer(url, origin, (scope) => bearer(req, res, scope)?.subject ?? null, () => tokenOf(req)?.subject ?? null, res)) return
      const wardrobeMatch = url.pathname.match(/^\/api\/launcher\/wardrobe\/([a-z]+)$/)
      if (wardrobeMatch && (req.method === 'GET' || req.method === 'PUT')) return wardrobe(req, res, url, wardrobeMatch[1]!)
      if (req.method === 'POST' && url.pathname === '/__mock/config') {
        // Test control: switch the approving account, deny the next consent or make the wardrobe unavailable.
        const change = JSON.parse(await body(req)) as Partial<MockConfig> & { plugins?: boolean }
        if (change.plugins !== undefined) plugins.enable(config.subject, change.plugins)
        Object.assign(config, change)
        return json(res, 200, config)
      }
      if (req.method === 'POST' && url.pathname === '/__mock/active') {
        // Test control: another device changes what is worn.
        const change = JSON.parse(await body(req)) as { subject: string; kind: 'skins' | 'capes'; id: string | null }
        const data = wardrobes.get(change.subject)
        if (!data) return json(res, 404, { error: 'not_found' })
        if (change.kind === 'skins') data.activeSkin = change.id
        else data.activeCape = change.id
        return json(res, 200, { ok: true })
      }
      if (req.method === 'GET' && url.pathname === '/__mock/open') {
        // Plays the browser for MCWL_E2E_OPEN_VIA: follow the authorization redirect to the launcher's loopback callback.
        const target = new URL(url.searchParams.get('url') ?? '')
        if (target.origin === origin && target.pathname === '/oauth/authorize') await (await fetch(target)).body?.cancel()
        return json(res, 200, { opened: target.pathname })
      }
      if (req.method === 'GET' && url.pathname === '/__mock/state') {
        return json(res, 200, Object.fromEntries([...wardrobes].map(([subject, data]) => [subject, { activeSkin: data.activeSkin, activeCape: data.activeCape }])))
      }
      if (req.method === 'GET' && url.pathname === '/player') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('MC World mock profile')
        return
      }
      json(res, 404, { error: 'not_found' })
    })().catch(() => {
      if (!res.headersSent) json(res, 500, { error: 'server_error' })
    })
  })
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    origin, config, plugins, wardrobes, profiles, log, accounts,
    /** Revoke every access token (forces the launcher to refresh). */
    expireAccess: () => access.clear(),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
