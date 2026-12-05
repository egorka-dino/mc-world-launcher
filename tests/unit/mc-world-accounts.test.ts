import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { AccountStore } from '../../src/adapters/accounts/accountStore'
import { createPkce, listenForCallback } from '../../src/adapters/accounts/loopback'
import { McWorldApi, MC_WORLD_ORIGIN, PLAYER_URL } from '../../src/adapters/accounts/mcWorld'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import { offlineUuid } from '../../src/core/offlineUuid'
import { McWorldAccounts } from '../../src/core/services/McWorldAccounts'
import { OFFLINE_ACCESS_TOKEN, SessionServiceImpl } from '../../src/core/services/SessionService'

const alex = { id: 'site-alex', nickname: 'Alex_99', displayName: 'Алекс', avatarUrl: null }
const steve = { id: 'site-steve', nickname: 'Steve', displayName: 'Саша', avatarUrl: null }
const json = (data: unknown, status = 200) => Response.json(data, { status })
const grant = (suffix: string) => ({ access_token: `access-${suffix}`, refresh_token: `refresh-${suffix}`, expires_in: 900 })

function fixture() {
  const raw = new MemoryStore()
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
  const store = new AccountStore(raw, { available, encrypt, decrypt })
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
      callback.search = new URLSearchParams({ code, state: authorize.searchParams.get('state')! }).toString()
      expect((await fetch(callback)).status).toBe(200)
    })
  }
  async function signIn(s: ReturnType<typeof service>, profile = alex, suffix = 'alex') {
    browser(suffix)
    request.mockResolvedValueOnce(json(grant(suffix))).mockResolvedValueOnce(json(profile))
    await s.accounts.signIn(null)
    return s.accounts.selected!
  }
  return { ...service(), service, request, open, browser, signIn, store, raw, available, encrypt, decrypt, clock }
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
    const first = await listenForCallback('state')
    const second = await listenForCallback('another')
    try {
      expect(first.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d+\/callback$/)
      expect(first.redirectUri).not.toBe(second.redirectUri)
      expect((await fetch(`${first.redirectUri}?state=wrong&code=untrusted`)).status).toBe(400)
      expect((await fetch(`${first.redirectUri}?state=state&state=state&code=untrusted`)).status).toBe(400)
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
    const cancelled = await listenForCallback('state')
    cancelled.close()
    await expect(cancelled.result).resolves.toBeNull()
    const timedOut = await listenForCallback('state', 5)
    await expect(timedOut.result).resolves.toBeNull()
    await expect(fetch(timedOut.redirectUri)).rejects.toThrow()
    const denied = await listenForCallback('state')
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
  it('persists encrypted refresh tokens, fails closed if safe storage is unavailable, and restores after restart', async () => {
    const f = fixture()
    f.available.mockResolvedValueOnce(false)
    await expect(f.accounts.signIn(null)).rejects.toMatchObject({ code: 'ACCOUNT_STORAGE_FAILED' })
    expect(f.open).not.toHaveBeenCalled()
    const id = await f.signIn(f)
    expect(f.encrypt).toHaveBeenCalledWith('refresh-alex')
    const stored = JSON.stringify(f.raw.get('mcWorldAccounts'))
    expect(stored).not.toMatch(/access-alex|refresh-alex/)
    expect(stored).not.toContain(Buffer.from('refresh-alex').toString('base64'))
    const restarted = f.service()
    expect(restarted.session.get()).toMatchObject({ nickname: 'Alex_99', activeAccountId: id })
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
    expect(await f.session.launchSession()).toEqual(expected)
    f.request.mockRejectedValueOnce(new Error('offline'))
    expect(await f.session.launchSession()).toEqual(expected)
    expect(f.accounts.summaries()[0]?.needsLogin).toBe(false)
    f.clock.mockReturnValue(901_000)
    f.request.mockRejectedValueOnce(new Error('offline during refresh'))
    expect(await f.session.launchSession()).toEqual(expected)
    expect(f.accounts.summaries()[0]?.needsLogin).toBe(false)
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
    expect(String(url)).toBe(`${MC_WORLD_ORIGIN}/oauth/revoke`)
    expect((req?.body as URLSearchParams).get('token')).toBe('refresh-rotated')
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
    expect(f.accounts.summaries()).toMatchObject([{ id, needsLogin: false }])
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
})
