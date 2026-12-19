import { createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountStore } from '../../src/adapters/accounts/accountStore'
import { createPkce, listenForCallback } from '../../src/adapters/accounts/loopback'
import { McWorldApi, MC_WORLD_ORIGIN, PLAYER_URL } from '../../src/adapters/accounts/mcWorld'
import { buildLaunchOptions } from '../../src/adapters/xmcl/launcher'
import { offlineUuid } from '../../src/core/offlineUuid'
import { McWorldAccounts } from '../../src/core/services/McWorldAccounts'
import { LauncherError } from '../../src/shared/errors'
import { OFFLINE_ACCESS_TOKEN, SessionServiceImpl } from '../../src/core/services/SessionService'

const alex = { nickname: 'Alex_99', displayName: 'Алекс', avatarUrl: null }
const steve = { nickname: 'Steve', displayName: 'Саша', avatarUrl: null }
const json = (data: unknown, status = 200) => Response.json(data, { status })
const grant = (suffix: string) => ({ access_token: `access-${suffix}`, refresh_token: `refresh-${suffix}`, expires_in: 900 })
const providerGrant = (subject: string, grantId: string, secret = 'original') => ({
  access_token: `google%3A${subject}:${grantId}:access-${secret}`,
  refresh_token: `google%3A${subject}:${grantId}:refresh-${secret}`,
  expires_in: 900,
})
const scratch: string[] = []

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'mcwl-accounts-'))
  scratch.push(dir)
  const file = join(dir, 'accounts.json')
  const key = randomBytes(32)
  const available = vi.fn(async () => true)
  const encrypt = vi.fn(async (secret: string) => {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
  })
  const decrypt = vi.fn(async (buffer: Buffer) => {
    const decipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12))
    decipher.setAuthTag(buffer.subarray(12, 28))
    return Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8')
  })
  const store = new AccountStore(file, { available, encrypt, decrypt })
  const open = vi.fn<(url: string) => Promise<void>>()
  const request = vi.fn<typeof fetch>()
  const api = new McWorldApi(open, request)
  const clock = vi.fn(() => 0)
  function service() {
    let username = 'Offline_Name'
    const accounts = new McWorldAccounts(store, api, () => { session.publish() }, clock)
    const session = new SessionServiceImpl({
      get: () => ({ username }), setUsername: (next) => ({ username: username = next }),
    }, accounts)
    return { accounts, session }
  }
  function browser(code: string) {
    open.mockImplementationOnce(async (input) => {
      const authorize = new URL(input)
      const callback = new URL(authorize.searchParams.get('redirect_uri')!)
      callback.search = new URLSearchParams({ code, state: authorize.searchParams.get('state')!, iss: MC_WORLD_ORIGIN }).toString()
      expect((await fetch(callback)).status).toBe(200)
    })
  }
  async function signIn(s: ReturnType<typeof service>, profile = alex, suffix = 'alex') {
    browser(suffix)
    request.mockResolvedValueOnce(json(grant(suffix))).mockResolvedValueOnce(json(profile))
    await s.accounts.signIn(null)
    return s.accounts.selected!
  }
  return { ...service(), service, request, open, browser, signIn, store, file, available, encrypt, decrypt, clock }
}

describe('authorization through the system browser', () => {
  it('creates independent S256 verifier and state values', () => {
    const pkce = createPkce()
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(pkce.state).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(pkce.state).not.toBe(pkce.verifier)
    expect(pkce.challenge).toBe(createHash('sha256').update(pkce.verifier).digest('base64url'))
    expect(createPkce().state).not.toBe(pkce.state)
  })

  it('binds to an ephemeral IPv4 loopback port and accepts exactly one matching callback', async () => {
    const first = await listenForCallback('state', MC_WORLD_ORIGIN)
    const second = await listenForCallback('another', MC_WORLD_ORIGIN)
    try {
      expect(first.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d+\/callback$/)
      expect(Number(new URL(first.redirectUri).port)).toBeGreaterThanOrEqual(1024)
      expect(Number(new URL(first.redirectUri).port)).toBeLessThanOrEqual(65535)
      expect(first.redirectUri).not.toBe(second.redirectUri)
      expect((await fetch(`${first.redirectUri}?state=wrong&code=untrusted`)).status).toBe(400)
      expect((await fetch(`${first.redirectUri}?state=state&state=state&code=untrusted`)).status).toBe(400)
      expect((await fetch(`${first.redirectUri}?state=state&code=untrusted&iss=https://other.example`)).status).toBe(400)
      const issuer = encodeURIComponent(MC_WORLD_ORIGIN)
      expect((await fetch(`${first.redirectUri}?state=state&code=untrusted&iss=${issuer}&iss=${issuer}`)).status).toBe(400)
      expect((await fetch(first.redirectUri.replace('callback', 'other') + '?state=state&code=untrusted')).status).toBe(404)
      expect((await fetch(`${first.redirectUri}?state=state&code=approved`)).status).toBe(200)
      await expect(first.result).resolves.toBe('approved')
      await expect(fetch(`${first.redirectUri}?state=state&code=again`)).rejects.toThrow()
    } finally {
      first.close()
      second.close()
    }
  })

  it('closes on cancel, timeout, and OAuth denial', async () => {
    const cancelled = await listenForCallback('state', MC_WORLD_ORIGIN)
    cancelled.close()
    await expect(cancelled.result).resolves.toBeNull()
    const timedOut = await listenForCallback('state', MC_WORLD_ORIGIN, 5)
    await expect(timedOut.result).resolves.toBeNull()
    await expect(fetch(timedOut.redirectUri)).rejects.toThrow()
    const denied = await listenForCallback('state', MC_WORLD_ORIGIN)
    try {
      await fetch(`${denied.redirectUri}?state=state&error=access_denied`)
      await expect(denied.result).resolves.toBeNull()
    } finally {
      denied.close()
    }
  })

  it('exchanges the code using the original verifier and redirect URI, without exposing tokens', async () => {
    const f = fixture()
    await f.signIn(f)
    const url = new URL(f.open.mock.calls[0]![0])
    expect(url.origin + url.pathname).toBe(`${MC_WORLD_ORIGIN}/oauth/authorize`)
    expect(url.searchParams.get('client_id')).toBe('mc-world-launcher')
    expect(url.searchParams.get('scope')).toBe('launcher:profile')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    const [endpoint, init] = f.request.mock.calls[0]!
    const form = init?.body as URLSearchParams
    expect(String(endpoint)).toBe(`${MC_WORLD_ORIGIN}/oauth/token`)
    expect(new Headers(init?.headers).has('Authorization')).toBe(false)
    expect(form.getAll('client_id')).toEqual(['mc-world-launcher'])
    expect(form.get('grant_type')).toBe('authorization_code')
    expect(form.get('code')).toBe('alex')
    expect(form.get('redirect_uri')).toBe(url.searchParams.get('redirect_uri'))
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(url.searchParams.get('code_challenge'))
    expect(f.request.mock.calls[1]).toMatchObject([new URL(`${MC_WORLD_ORIGIN}/api/launcher/me`), {
      headers: { Authorization: 'Bearer access-alex' }, redirect: 'error',
    }])
    expect(JSON.stringify(f.session.get())).not.toMatch(/access-alex|refresh-alex|encryptedRefreshToken/)
  })
})

describe('saved MC World accounts', () => {
  it('replaces a previous sign-in to the same account after a nickname change', async () => {
    const f = fixture()
    const first = providerGrant('12345', 'first')
    const differentAccount = providerGrant('67890', 'other')
    const second = providerGrant('12345', 'second')
    const renamed = { ...alex, nickname: 'phantom' }
    f.browser('first')
    f.request.mockResolvedValueOnce(json(first)).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(null)
    f.browser('other')
    f.request.mockResolvedValueOnce(json(differentAccount)).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(null)
    const otherId = f.accounts.selected

    f.browser('second')
    f.request.mockResolvedValueOnce(json(second)).mockResolvedValueOnce(json(renamed))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    await f.accounts.signIn(null)
    expect(f.accounts.summaries()).toMatchObject([
      { id: f.accounts.selected, nickname: 'phantom' },
      { id: otherId, nickname: 'Alex_99' },
    ])
    const record = f.store.read().accounts[0]!
    expect(await f.store.decrypt(record)).toBe(second.refresh_token)
    expect(record.accountKey).toBeDefined()
    expect(JSON.stringify(f.session.get())).not.toContain(record.accountKey)
    await vi.waitFor(() => {
      const body = f.request.mock.lastCall?.[1]?.body as URLSearchParams
      expect(Object.fromEntries(body)).toEqual({
        client_id: 'mc-world-launcher', token: first.refresh_token, token_type_hint: 'refresh_token',
      })
    })
  })

  it('collapses 0.3.0 duplicates on startup and refreshes the newest usable grant', async () => {
    const f = fixture()
    const old = providerGrant('12345', 'old')
    const newest = providerGrant('12345', 'latest', 'rotated')
    const unavailable = providerGrant('12345', 'uncertain')
    const other = providerGrant('67890', 'other')
    const expires = 30 * 24 * 60 * 60 * 1000
    const legacy = await Promise.all([old, newest, unavailable, other].map(async (tokens, index) => ({
      id: randomUUID(), profile: { ...alex, nickname: 'phantom' },
      encryptedRefreshToken: await f.store.encrypt(tokens.refresh_token),
      refreshExpiresAt: expires + index,
      refreshUncertain: tokens === unavailable,
    })))
    f.store.save({ selected: legacy[0]!.id, accounts: legacy })

    f.request.mockResolvedValue(new Response(null, { status: 200 }))
    const restarted = f.service()
    await restarted.accounts.restoreAccountKeys()
    expect(restarted.session.get()).toMatchObject({ activeAccountId: legacy[1]!.id, nickname: 'phantom' })
    expect(restarted.accounts.summaries().map(({ id }) => id)).toEqual([legacy[1]!.id, legacy[3]!.id])
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2))
    const revoked = f.request.mock.calls.map(([, init]) => Object.fromEntries(init?.body as URLSearchParams))
    expect(revoked.map(({ token }) => token).sort()).toEqual([old.refresh_token, unavailable.refresh_token].sort())
    expect(revoked.every(({ token_type_hint }) => token_type_hint === 'refresh_token')).toBe(true)
    f.request.mockReset()
    expect(f.store.read().accounts[0]?.encryptedRefreshToken).toBe(legacy[1]!.encryptedRefreshToken)
    expect(f.service().accounts.summaries()).toEqual(restarted.accounts.summaries())

    const rotated = providerGrant('12345', 'latest', 'after-restart')
    f.request.mockResolvedValueOnce(json(rotated)).mockResolvedValueOnce(json({ ...alex, nickname: 'phantom' }))
    expect(await restarted.session.launchSession()).toMatchObject({ name: 'phantom' })
    expect((f.request.mock.calls[0]?.[1]?.body as URLSearchParams).get('refresh_token')).toBe(newest.refresh_token)
  })

  it('persists encrypted refresh tokens, fails closed if safe storage is unavailable, and restores after restart', async () => {
    const f = fixture()
    f.available.mockResolvedValueOnce(false)
    await expect(f.accounts.signIn(null)).rejects.toMatchObject({ code: 'ACCOUNT_STORAGE_FAILED' })
    expect(f.open).not.toHaveBeenCalled()
    const id = await f.signIn(f)
    expect(f.encrypt).toHaveBeenCalledWith('refresh-alex')
    const stored = readFileSync(f.file, 'utf8')
    expect(stored).not.toMatch(/access-alex|refresh-alex/)
    expect(stored).not.toContain(Buffer.from('refresh-alex').toString('base64'))
    const restarted = f.service()
    expect(restarted.session.get()).toMatchObject({ nickname: 'Alex_99', activeAccountId: id })
    // The launcher hides «Войти через MC World» while a restored account is still signed in.
    expect(restarted.accounts.summaries()).toEqual([expect.objectContaining({ id, needsLogin: false })])
    f.request.mockResolvedValueOnce(json(grant('new'))).mockResolvedValueOnce(json(alex))
    await restarted.session.launchSession()
    expect(f.decrypt).toHaveBeenCalledOnce()
  })

  it('switches accounts and the original offline nickname without another browser login', async () => {
    const f = fixture()
    const first = await f.signIn(f)
    const second = await f.signIn(f, steve, 'steve')
    expect(f.session.get()).toMatchObject({ nickname: 'Steve', activeAccountId: second })
    f.accounts.select(first)
    expect(f.session.get()).toMatchObject({ nickname: 'Alex_99', activeAccountId: first })
    expect(() => f.session.setNickname('Changed')).toThrow()
    f.accounts.select(null)
    expect(await f.session.launchSession()).toMatchObject({ name: 'Offline_Name' })
    expect(f.open).toHaveBeenCalledTimes(2)
    expect(f.service().accounts.summaries()).toHaveLength(2)
  })

  it('uses the current site nickname and a Minecraft offline UUID, including when the site is unavailable', async () => {
    const f = fixture()
    await f.signIn(f)
    f.request.mockResolvedValueOnce(json({ ...alex, nickname: 'Alex_New' }))
    const expected = { name: 'Alex_New', uuid: offlineUuid('Alex_New'), accessToken: OFFLINE_ACCESS_TOKEN, userType: 'legacy' }
    const session = await f.session.launchSession()
    expect(session).toEqual(expected)
    expect(f.session.get()).toMatchObject({ nickname: 'Alex_New', accounts: [{ nickname: 'Alex_New' }] })
    expect(buildLaunchOptions({ gameDir: '/game', versionId: '1.21.1', javaPath: '/java', memoryMb: 3072, session }))
      .toMatchObject({ gameProfile: { name: 'Alex_New', id: expected.uuid } })
    f.request.mockRejectedValueOnce(new Error('offline'))
    expect(await f.session.launchSession()).toEqual(expected)
    expect(f.accounts.summaries()[0]?.needsLogin).toBe(false)
    f.clock.mockReturnValue(901_000)
    f.request.mockRejectedValueOnce(new Error('offline during refresh'))
    expect(await f.session.launchSession()).toEqual(expected)
    expect(f.accounts.summaries()[0]).toMatchObject({ needsLogin: true, offlineFallback: true })
    const calls = f.request.mock.calls.length
    expect(await f.session.launchSession()).toEqual(expected)
    expect(await f.service().session.launchSession()).toEqual(expected)
    expect(f.request).toHaveBeenCalledTimes(calls)
  })

  it('handles a missing nickname, opens the fixed profile page and rechecks before launching', async () => {
    const f = fixture()
    f.browser('no-nick')
    f.request.mockResolvedValueOnce(json(grant('no-nick'))).mockResolvedValueOnce(json({ ...alex, nickname: null }))
    await f.accounts.signIn(null)
    f.request.mockResolvedValueOnce(json({ ...alex, nickname: null }))
    await expect(f.session.launchSession()).rejects.toMatchObject({ code: 'ACCOUNT_NICKNAME_REQUIRED' })
    expect(f.session.get()).toMatchObject({ nickname: null, uuid: null })
    f.open.mockResolvedValueOnce(undefined)
    await f.accounts.openProfile()
    expect(f.open).toHaveBeenLastCalledWith(PLAYER_URL)
    f.request.mockResolvedValueOnce(json(alex)).mockResolvedValueOnce(json(alex))
    await f.accounts.recheck(f.accounts.selected!)
    expect(await f.session.launchSession()).toMatchObject({ name: 'Alex_99' })
  })

  it('refreshes only once for concurrent calls and revokes the rotated token at logout', async () => {
    const f = fixture()
    const id = await f.signIn(f)
    f.clock.mockReturnValue(901_000)
    f.request.mockResolvedValueOnce(json(grant('rotated')))
      .mockResolvedValueOnce(json(alex)).mockResolvedValueOnce(json({ id: 'srv', players: ['Steve'] }))
    const [launch, names] = await Promise.all([f.session.launchSession(), f.accounts.players(id, ['srv'])])
    expect(launch.name).toBe('Alex_99')
    expect(names).toEqual({ srv: ['Steve'] })
    const tokenCalls = f.request.mock.calls.filter(([url]) => String(url).endsWith('/oauth/token'))
    expect(tokenCalls).toHaveLength(2)
    expect((tokenCalls[1]?.[1]?.body as URLSearchParams).get('refresh_token')).toBe('refresh-alex')
    expect(f.encrypt).toHaveBeenLastCalledWith('refresh-rotated')
    f.request.mockResolvedValueOnce(new Response(null, { status: 200 }))
    await f.accounts.signOut(id)
    const [url, req] = f.request.mock.lastCall!
    expect(String(url)).toBe(`${MC_WORLD_ORIGIN}/oauth/token`)
    expect(Object.fromEntries(req?.body as URLSearchParams)).toEqual({
      client_id: 'mc-world-launcher', token: 'refresh-rotated', token_type_hint: 'refresh_token',
    })
    expect(f.accounts.summaries()).toEqual([])
    expect(f.session.get().nickname).toBe('Offline_Name')
    expect(f.service().accounts.summaries()).toEqual([])
  })

  it('rotates on a 401 and persists the need to sign in again when the refresh is expired or revoked', async () => {
    const f = fixture()
    const id = await f.signIn(f)
    f.request.mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ error: 'invalid_grant' }, 400))
    await expect(f.session.launchSession()).rejects.toMatchObject({ code: 'ACCOUNT_REAUTH_REQUIRED' })
    expect(f.service().accounts.summaries()).toMatchObject([{ id, needsLogin: true }])
    expect(f.store.read().accounts[0]?.encryptedRefreshToken).toBeNull()
    const calls = f.request.mock.calls.length
    await expect(f.accounts.players(id, ['srv'])).resolves.toEqual({})
    expect(f.request).toHaveBeenCalledTimes(calls)
    f.browser('again')
    f.request.mockResolvedValueOnce(json(grant('again'))).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(id)
    expect(f.accounts.summaries()).toMatchObject([{ id: f.accounts.selected, needsLogin: false }])
    expect(f.accounts.selected).not.toBe(id)
  })

  it('requests names for the selected account only and drops an in-flight reply after switching', async () => {
    const f = fixture()
    const id = await f.signIn(f)
    f.request.mockImplementationOnce(async () => {
      f.accounts.select(null)
      return json({ id: 'srv', players: ['Steve', 'Steve'] })
    })
    await expect(f.accounts.players(id, ['srv'])).resolves.toEqual({})
    const calls = f.request.mock.calls.length
    await expect(f.accounts.players(id, ['srv'])).resolves.toEqual({})
    expect(f.request).toHaveBeenCalledTimes(calls)
  })

  it('saves the in-flight reservation before sending, so recovery after a crash cannot reuse the refresh token', async () => {
    const f = fixture()
    await f.signIn(f)
    f.clock.mockReturnValue(901_000)
    f.request.mockImplementationOnce(async () => {
      expect(f.store.read().accounts[0]?.refreshUncertain).toBe(true)
      const restarted = f.service()
      expect(restarted.accounts.summaries()[0]).toMatchObject({ needsLogin: true, offlineFallback: true })
      expect(await restarted.session.launchSession()).toMatchObject({ name: 'Alex_99' })
      return json(grant('rotated'))
    }).mockImplementationOnce(async () => {
      expect(f.store.read().accounts[0]?.refreshUncertain).toBe(false)
      expect(f.encrypt).toHaveBeenLastCalledWith('refresh-rotated')
      return json(alex)
    })
    await f.session.launchSession()
    expect(f.request.mock.calls.filter(([, init]) => (init?.body as URLSearchParams | undefined)?.get('grant_type') === 'refresh_token'))
      .toHaveLength(1)
  })

  it('keeps the session when a refresh fails before reaching the site (offline, DNS)', async () => {
    const f = fixture()
    await f.signIn(f)
    f.clock.mockReturnValue(901_000)
    const offline = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) })
    f.request.mockRejectedValueOnce(offline)
    await f.session.launchSession().catch(() => undefined)
    expect(f.store.read().accounts[0]).toMatchObject({ refreshUncertain: false })
    expect(f.service().accounts.summaries()[0]).toMatchObject({ needsLogin: false })

    f.request.mockResolvedValueOnce(json(grant('rotated'))).mockResolvedValueOnce(json(alex))
    await expect(f.session.launchSession()).resolves.toMatchObject({ name: 'Alex_99' })
    const refreshes = f.request.mock.calls.flatMap(([, init]) => {
      const body = init?.body as URLSearchParams | undefined
      return body?.get('grant_type') === 'refresh_token' ? [body.get('refresh_token')] : []
    })
    expect(refreshes).toEqual(['refresh-alex', 'refresh-alex'])
  })

  it('keeps the reservation when a refresh may have reached the site (timeout, reset)', async () => {
    for (const failure of [
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) }),
      new TypeError('fetch failed'),
    ]) {
      const f = fixture()
      await f.signIn(f)
      f.clock.mockReturnValue(901_000)
      f.request.mockRejectedValueOnce(failure)
      await f.session.launchSession().catch(() => undefined)
      expect(f.store.read().accounts[0]).toMatchObject({ refreshUncertain: true })
    }
  })

  it('keeps the original 30-day expiry after rotation', async () => {
    const f = fixture()
    await f.signIn(f)
    const expiresAt = 30 * 24 * 60 * 60 * 1000
    expect(f.store.read().accounts[0]?.refreshExpiresAt).toBe(expiresAt)
    f.clock.mockReturnValue(expiresAt - 1000)
    f.request.mockResolvedValueOnce(json(grant('last'))).mockResolvedValueOnce(json(alex))
    await f.session.launchSession()
    expect(f.store.read().accounts[0]?.refreshExpiresAt).toBe(expiresAt)
    f.clock.mockReturnValue(expiresAt)
    const calls = f.request.mock.calls.length
    await expect(f.session.launchSession()).rejects.toMatchObject({ code: 'ACCOUNT_REAUTH_REQUIRED' })
    expect(f.request).toHaveBeenCalledTimes(calls)
  })

  it('does not use a new access token if saving the rotated refresh token fails', async () => {
    const f = fixture()
    await f.signIn(f)
    const save = f.store.save.bind(f.store)
    vi.spyOn(f.store, 'save').mockImplementationOnce(save).mockImplementationOnce(() => {
      throw new Error('disk write failed')
    })
    f.clock.mockReturnValue(901_000)
    f.request.mockResolvedValueOnce(json(grant('uncommitted')))
    await expect(f.session.launchSession()).rejects.toMatchObject({ code: 'ACCOUNT_STORAGE_FAILED' })
    expect(f.store.read().accounts[0]?.refreshUncertain).toBe(true)
    const calls = f.request.mock.calls.length
    await expect(f.service().session.launchSession()).resolves.toMatchObject({ name: 'Alex_99' })
    expect(f.request).toHaveBeenCalledTimes(calls)
  })

  it('limits names polling across account switches and honors the site backoff', async () => {
    const f = fixture()
    const first = await f.signIn(f)
    const second = await f.signIn(f, steve, 'steve')
    f.accounts.select(first)
    f.request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
    await expect(f.accounts.players(first, ['srv'])).resolves.toEqual({})
    const calls = f.request.mock.calls.length
    f.accounts.select(second)
    f.clock.mockReturnValue(59_999)
    await expect(f.accounts.players(second, ['srv'])).resolves.toEqual({})
    expect(f.request).toHaveBeenCalledTimes(calls)
    f.clock.mockReturnValue(60_000)
    f.request.mockResolvedValueOnce(json({ id: 'srv', players: ['Steve'] }))
    await expect(f.accounts.players(second, ['srv'])).resolves.toEqual({ srv: ['Steve'] })
    f.clock.mockReturnValue(89_999)
    await expect(f.accounts.players(second, ['srv'])).resolves.toEqual({ srv: ['Steve'] })
    expect(f.request).toHaveBeenCalledTimes(calls + 1)
  })
})

describe('wardrobe consent for a saved account', () => {
  const revoked = (f: ReturnType<typeof fixture>) => f.request.mock.calls
    .map(([, init]) => init?.body instanceof URLSearchParams ? init.body.get('token') : null)
    .filter((token): token is string => token !== null)

  it('replaces the pair after /me confirms the same account and revokes the old grant', async () => {
    const f = fixture()
    const old = providerGrant('12345', 'old')
    f.browser('old')
    f.request.mockResolvedValueOnce(json(old)).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(null)
    const id = f.accounts.selected!
    const upgraded = { ...providerGrant('12345', 'wardrobe'), scope: 'launcher:profile launcher:wardrobe' }
    f.browser('wardrobe')
    f.request.mockResolvedValueOnce(json(upgraded)).mockResolvedValueOnce(json(alex)).mockResolvedValueOnce(new Response(null, { status: 200 }))
    await f.accounts.grantWardrobe(id)
    expect(new URL(f.open.mock.lastCall![0]).searchParams.get('scope')).toBe('launcher:profile launcher:wardrobe')
    // /me was asked with the NEW access token.
    expect(new Headers(f.request.mock.calls[3]![1]!.headers).get('Authorization')).toBe(`Bearer ${upgraded.access_token}`)
    expect(f.accounts.selected).toBe(id)
    expect(await f.store.decrypt(f.store.read().accounts[0]!)).toBe(upgraded.refresh_token)
    await vi.waitFor(() => expect(revoked(f)).toEqual([old.refresh_token]))
  })

  it('keeps the old sign-in and revokes the new grant for another account or a grant without the wardrobe scope', async () => {
    const f = fixture()
    const old = providerGrant('12345', 'old')
    f.browser('old')
    f.request.mockResolvedValueOnce(json(old)).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(null)
    const id = f.accounts.selected!
    const saved = readFileSync(f.file, 'utf8')

    const stranger = providerGrant('67890', 'stranger')
    f.browser('stranger')
    f.request.mockResolvedValueOnce(json(stranger)).mockResolvedValueOnce(json(alex)).mockResolvedValue(new Response(null, { status: 200 }))
    await expect(f.accounts.grantWardrobe(id)).rejects.toMatchObject({ code: 'WARDROBE_ACCOUNT_MISMATCH' })
    expect(readFileSync(f.file, 'utf8')).toBe(saved)

    const narrowed = { ...providerGrant('12345', 'narrow'), scope: 'launcher:profile' }
    f.browser('narrow')
    f.request.mockResolvedValueOnce(json(narrowed))
    await expect(f.accounts.grantWardrobe(id)).rejects.toMatchObject({ code: 'WARDROBE_CONSENT_REQUIRED' })
    expect(readFileSync(f.file, 'utf8')).toBe(saved)
    await vi.waitFor(() => expect(revoked(f)).toEqual([stranger.refresh_token, narrowed.refresh_token]))
  })

  it('asks for the wardrobe again when signing in again to an account that had it', async () => {
    const f = fixture()
    f.browser('old')
    f.request.mockResolvedValueOnce(json(providerGrant('12345', 'old'))).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(null)
    const id = f.accounts.selected!
    const wardrobeScope = 'launcher:profile launcher:wardrobe'
    f.browser('wardrobe')
    f.request.mockResolvedValueOnce(json({ ...providerGrant('12345', 'wardrobe'), scope: wardrobeScope }))
      .mockResolvedValueOnce(json(alex)).mockResolvedValue(new Response(null, { status: 200 }))
    await f.accounts.grantWardrobe(id)
    expect(f.store.read().accounts[0]).toMatchObject({ wardrobe: true })
    await vi.waitFor(() => expect(revoked(f)).toHaveLength(1))

    f.clock.mockReturnValue(31 * 24 * 60 * 60 * 1000)
    f.browser('again')
    f.request.mockResolvedValueOnce(json({ ...providerGrant('12345', 'again'), scope: wardrobeScope })).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(id)
    expect(new URL(f.open.mock.lastCall![0]).searchParams.get('scope')).toBe(wardrobeScope)
    expect(f.store.read().accounts).toMatchObject([{ id: f.accounts.selected, wardrobe: true }])
    await vi.waitFor(() => expect(revoked(f)).toHaveLength(2))

    // The site granted less this time: the sign-in still works, and the next one asks for the profile only.
    f.clock.mockReturnValue(62 * 24 * 60 * 60 * 1000)
    f.browser('narrow')
    f.request.mockResolvedValueOnce(json({ ...providerGrant('12345', 'narrow'), scope: 'launcher:profile' })).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(f.accounts.selected)
    expect(f.store.read().accounts[0]?.wardrobe).toBeUndefined()
  })

  it('forgets the wardrobe access when the site answers that the grant lacks it', async () => {
    const f = fixture()
    f.browser('old')
    f.request.mockResolvedValueOnce(json(providerGrant('12345', 'old'))).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(null)
    const id = f.accounts.selected!
    f.browser('wardrobe')
    f.request.mockResolvedValueOnce(json({ ...providerGrant('12345', 'wardrobe'), scope: 'launcher:profile launcher:wardrobe' }))
      .mockResolvedValueOnce(json(alex)).mockResolvedValue(new Response(null, { status: 200 }))
    await f.accounts.grantWardrobe(id)
    await vi.waitFor(() => expect(revoked(f)).toHaveLength(1))
    await expect(f.accounts.forSelected(id, async () => { throw new LauncherError('WARDROBE_CONSENT_REQUIRED') }))
      .rejects.toMatchObject({ code: 'WARDROBE_CONSENT_REQUIRED' })
    expect(f.store.read().accounts[0]?.wardrobe).toBe(false)

    f.clock.mockReturnValue(31 * 24 * 60 * 60 * 1000)
    f.browser('again')
    f.request.mockResolvedValueOnce(json(providerGrant('12345', 'again'))).mockResolvedValueOnce(json(alex))
    await f.accounts.signIn(id)
    expect(new URL(f.open.mock.lastCall![0]).searchParams.get('scope')).toBe('launcher:profile')
  })

  it('without an account key accepts only the same site nickname', async () => {
    const f = fixture()
    await f.signIn(f)
    const id = f.accounts.selected!
    f.browser('other')
    f.request.mockResolvedValueOnce(json(grant('other'))).mockResolvedValueOnce(json(steve)).mockResolvedValue(new Response(null, { status: 200 }))
    await expect(f.accounts.grantWardrobe(id)).rejects.toMatchObject({ code: 'WARDROBE_ACCOUNT_MISMATCH' })
    f.browser('same')
    f.request.mockResolvedValueOnce(json(grant('same'))).mockResolvedValueOnce(json(alex))
    await f.accounts.grantWardrobe(id)
    expect(await f.store.decrypt(f.store.read().accounts[0]!)).toBe('refresh-same')
  })

  it('answers wardrobe calls only for the selected account', async () => {
    const f = fixture()
    const id = await f.signIn(f)
    await expect(f.accounts.forSelected('336edf2f-5440-3042-a4c9-f112227e3de9', async () => 'x')).rejects.toMatchObject({ code: 'CANCELLED' })
    await expect(f.accounts.forSelected(id, async (token) => token)).resolves.toBe('access-alex')
    const late = f.accounts.forSelected(id, async (token) => {
      f.accounts.select(null)
      return token
    })
    await expect(late).rejects.toMatchObject({ code: 'CANCELLED' })
  })
})
