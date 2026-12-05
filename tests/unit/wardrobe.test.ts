import { describe, expect, it, vi } from 'vitest'
import { McWorldApi, MC_WORLD_ORIGIN } from '../../src/adapters/accounts/mcWorld'
import { WardrobeService } from '../../src/core/services/WardrobeService'
import type { WardrobeAccounts } from '../../src/core/services/WardrobeService'
import type { McWorldWardrobeApi } from '../../src/core/ports'
import { LauncherError } from '../../src/shared/errors'
import { parseWardrobeItems, pngSize, skinLayout, WARDROBE_TEXTURE_MAX_BYTES } from '../../src/shared/wardrobe'
import { Texture } from '../helpers/skinArt'

const skin = { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', name: 'Лес', width: 64, height: 64, revision: 2, createdAt: 'c', updatedAt: 'u', model: 'slim' }
const cape = { id: '1b4e28ba-2fa1-41d2-883f-0016d3cca427', name: 'Плащ', width: 64, height: 32, revision: 1, createdAt: 'c', updatedAt: 'u', elytra: true }
const png = new Texture(64, 64).png()

describe('wardrobe contract parsing', () => {
  it('keeps valid items, skips broken or repeated ones and cleans names', () => {
    const items = parseWardrobeItems('skins', [skin, { ...skin }, { ...skin, id: 'nope' }, { ...skin, id: cape.id, model: 'wide' }, { ...skin, id: '9b2f3c4d-1111-4222-8333-444455556666', name: 'A\u0007B' }])
    expect(items.map((item) => item.id)).toEqual([skin.id, '9b2f3c4d-1111-4222-8333-444455556666'])
    expect(items[1]!.name).toBe('AB')
    expect(parseWardrobeItems('capes', [cape, { ...cape, id: skin.id, width: 128 }])).toEqual([cape])
  })

  it('knows the drawable skin layouts and reads PNG sizes', () => {
    expect([skinLayout(64, 64), skinLayout(64, 32), skinLayout(128, 128), skinLayout(64, 48), skinLayout(32, 32)]).toEqual(['modern', 'legacy', 'modern', null, null])
    expect(pngSize(png)).toEqual({ width: 64, height: 64 })
    expect(pngSize(Buffer.from('GIF89a........................'))).toBeNull()
  })
})

describe('McWorldApi wardrobe requests', () => {
  const api = (reply: Response | ((url: URL, init: RequestInit) => Response)) => {
    const request = vi.fn(async (url: URL | string, init?: RequestInit) => (typeof reply === 'function' ? reply(url as URL, init!) : reply))
    return { api: new McWorldApi(async () => undefined, request as unknown as typeof fetch), request }
  }

  it('lists a page with the bearer token on the site origin only', async () => {
    const { api: client, request } = api(Response.json({ hasProfile: true, activeId: skin.id, items: [skin, { broken: true }], nextCursor: 'opaque/1' }))
    await expect(client.wardrobeList('tok', 'skins', 'opaque/0')).resolves.toEqual({ kind: 'skins', hasProfile: true, activeId: skin.id, items: [skin], nextCursor: 'opaque/1' })
    const [url, init] = request.mock.calls[0]!
    expect(String(url)).toBe(`${MC_WORLD_ORIGIN}/api/launcher/wardrobe/skins?limit=20&cursor=opaque%2F0`)
    expect(new Headers(init!.headers).get('Authorization')).toBe('Bearer tok')
    expect(init!.redirect).toBe('error')
    expect(init!.credentials).toBeUndefined()
  })

  it('maps the documented errors', async () => {
    const cases: [number, string, string][] = [
      [401, 'invalid_token', 'ACCOUNT_REAUTH_REQUIRED'],
      [403, 'insufficient_scope', 'WARDROBE_CONSENT_REQUIRED'],
      [400, 'invalid_request', 'ACCOUNT_UNAVAILABLE'],
      [503, 'temporarily_unavailable', 'ACCOUNT_UNAVAILABLE'],
    ]
    for (const [status, error, code] of cases) {
      await expect(api(Response.json({ error }, { status })).api.wardrobeList('t', 'capes', null)).rejects.toMatchObject({ code })
    }
    await expect(api(Response.json({ error: 'not_found' }, { status: 404 })).api.wardrobeTexture('t', 'skins', skin.id)).rejects.toMatchObject({ code: 'WARDROBE_ITEM_MISSING' })
    await expect(api(Response.json({ hasProfile: 'yes' })).api.wardrobeList('t', 'capes', null)).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
  })

  it('accepts only real, small PNG textures', async () => {
    const ok = api(new Response(png, { headers: { 'Content-Type': 'image/png' } }))
    await expect(ok.api.wardrobeTexture('t', 'skins', skin.id)).resolves.toMatchObject({ width: 64, height: 64 })
    expect(String(ok.request.mock.calls[0]![0])).toBe(`${MC_WORLD_ORIGIN}/api/launcher/wardrobe/skins?id=${skin.id}`)
    await expect(api(new Response(png, { headers: { 'Content-Type': 'text/html' } })).api.wardrobeTexture('t', 'skins', skin.id)).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
    await expect(api(new Response('not a png', { headers: { 'Content-Type': 'image/png' } })).api.wardrobeTexture('t', 'skins', skin.id)).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
    const huge = new Uint8Array(WARDROBE_TEXTURE_MAX_BYTES + 1)
    huge.set(png)
    await expect(api(new Response(huge, { headers: { 'Content-Type': 'image/png' } })).api.wardrobeTexture('t', 'skins', skin.id)).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
  })

  it('selects with id and previousId and turns 409/404 into outcomes with the current state', async () => {
    const put = api((_url, init) => {
      expect(init.method).toBe('PUT')
      expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
      expect(JSON.parse(init.body as string)).toEqual({ id: null, previousId: cape.id })
      return Response.json({ hasProfile: true, activeId: null })
    })
    await expect(put.api.wardrobeSelect('t', 'capes', null, cape.id)).resolves.toEqual({ kind: 'capes', outcome: 'applied', state: { hasProfile: true, activeId: null } })
    await expect(api(Response.json({ error: 'selection_conflict', hasProfile: true, activeId: skin.id }, { status: 409 })).api.wardrobeSelect('t', 'skins', skin.id, null))
      .resolves.toEqual({ kind: 'skins', outcome: 'conflict', state: { hasProfile: true, activeId: skin.id } })
    await expect(api(Response.json({ error: 'profile_required', hasProfile: false, activeId: null }, { status: 409 })).api.wardrobeSelect('t', 'skins', skin.id, null))
      .resolves.toMatchObject({ outcome: 'profileRequired', state: { hasProfile: false } })
    await expect(api(Response.json({ error: 'not_found' }, { status: 404 })).api.wardrobeSelect('t', 'skins', skin.id, null)).resolves.toMatchObject({ outcome: 'missing', state: null })
    await expect(api(Response.json({ error: 'request_too_large' }, { status: 413 })).api.wardrobeSelect('t', 'skins', skin.id, null)).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
  })

  it('asks for the wardrobe scope only when told to and keeps the profile scope for the ordinary sign-in', async () => {
    const opened: string[] = []
    const client = new McWorldApi(async (url) => {
      opened.push(url)
      const authorize = new URL(url)
      const callback = new URL(authorize.searchParams.get('redirect_uri')!)
      callback.search = new URLSearchParams({ error: 'access_denied', state: authorize.searchParams.get('state')! }).toString()
      await fetch(callback)
    })
    await expect(client.authorize(new AbortController().signal)).rejects.toMatchObject({ code: 'CANCELLED' })
    await expect(client.authorize(new AbortController().signal, 'launcher:profile launcher:wardrobe')).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(opened.map((url) => new URL(url).searchParams.get('scope'))).toEqual(['launcher:profile', 'launcher:profile launcher:wardrobe'])
  })
})

describe('WardrobeService', () => {
  function service() {
    const accounts = {
      selected: 'a1' as string | null,
      forSelected: vi.fn(async <T>(id: string, run: (token: string) => Promise<T>) => {
        if (id !== accounts.selected) throw new LauncherError('CANCELLED')
        return run(`token-${id}`)
      }),
      grantWardrobe: vi.fn(async () => undefined),
    }
    const api: McWorldWardrobeApi = {
      wardrobeList: vi.fn(async (_t, kind) => ({ kind, hasProfile: true, activeId: null, items: [], nextCursor: null })) as never,
      wardrobeTexture: vi.fn(async () => ({ png: new Uint8Array(png), width: 64, height: 64 })),
      wardrobeSelect: vi.fn(async (_t, kind) => ({ kind, outcome: 'applied' as const, state: { hasProfile: true, activeId: null } })),
    }
    return { accounts, api, wardrobe: new WardrobeService(accounts as WardrobeAccounts, api) }
  }

  it('tags replies with the account and keeps textures only for the selected one', async () => {
    const { accounts, api, wardrobe } = service()
    await expect(wardrobe.list('a1', 'skins', null)).resolves.toMatchObject({ accountId: 'a1', kind: 'skins' })
    const first = await wardrobe.texture('a1', 'skins', skin.id, 2)
    expect(first.dataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`)
    await wardrobe.texture('a1', 'skins', skin.id, 2)
    expect(api.wardrobeTexture).toHaveBeenCalledTimes(1)
    // A new revision is a new texture.
    await wardrobe.texture('a1', 'skins', skin.id, 3)
    expect(api.wardrobeTexture).toHaveBeenCalledTimes(2)

    accounts.selected = 'a2'
    wardrobe.syncAccount()
    await expect(wardrobe.texture('a1', 'skins', skin.id, 2)).rejects.toMatchObject({ code: 'CANCELLED' })
    accounts.selected = 'a1'
    await wardrobe.texture('a1', 'skins', skin.id, 2)
    // Switching away dropped a1's textures, so they are fetched again.
    expect(api.wardrobeTexture).toHaveBeenCalledTimes(3)
  })

  it('rejects textures larger than the preview accepts', async () => {
    const { api, wardrobe } = service()
    vi.mocked(api.wardrobeTexture).mockResolvedValueOnce({ png: new Uint8Array(png), width: 2048, height: 2048 })
    await expect(wardrobe.texture('a1', 'skins', skin.id, 1)).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
  })

  it('passes selections and consent through for the named account', async () => {
    const { accounts, api, wardrobe } = service()
    await expect(wardrobe.select('a1', 'capes', null, cape.id)).resolves.toMatchObject({ accountId: 'a1', outcome: 'applied' })
    expect(api.wardrobeSelect).toHaveBeenCalledWith('token-a1', 'capes', null, cape.id)
    await wardrobe.authorize('a1')
    expect(accounts.grantWardrobe).toHaveBeenCalledWith('a1')
  })
})
