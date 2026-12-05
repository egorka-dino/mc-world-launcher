import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountStore } from '../../src/adapters/accounts/accountStore'
import { McWorldApi } from '../../src/adapters/accounts/mcWorld'
import { McWorldAccounts } from '../../src/core/services/McWorldAccounts'
import { WardrobeService } from '../../src/core/services/WardrobeService'
import { pngSize } from '../../src/shared/wardrobe'
import { startWardrobeMock } from '../helpers/wardrobeMockServer'

type Mock = Awaited<ReturnType<typeof startWardrobeMock>>
let mock: Mock
const dirs: string[] = []

beforeEach(async () => {
  mock = await startWardrobeMock()
})
afterEach(async () => {
  await mock.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The real adapters and services against the mock over HTTP; the browser is replaced by following the redirect. */
function launcher() {
  const dir = mkdtempSync(join(tmpdir(), 'mcwl-wardrobe-'))
  dirs.push(dir)
  const key = randomBytes(32)
  const secrets = {
    available: async () => true,
    encrypt: async (secret: string) => {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      return Buffer.concat([iv, cipher.update(secret, 'utf8'), cipher.final(), cipher.getAuthTag()])
    },
    decrypt: async (buffer: Buffer) => {
      const decipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12))
      decipher.setAuthTag(buffer.subarray(buffer.length - 16))
      return Buffer.concat([decipher.update(buffer.subarray(12, buffer.length - 16)), decipher.final()]).toString('utf8')
    },
  }
  const opened: string[] = []
  const api = new McWorldApi(async (url) => {
    opened.push(url)
    await (await fetch(url)).body?.cancel()
  }, fetch, mock.origin)
  const changed = vi.fn()
  const file = join(dir, 'accounts.json')
  const accounts = new McWorldAccounts(new AccountStore(file, secrets), api, changed)
  const wardrobe = new WardrobeService(accounts, api)
  return { accounts, wardrobe, opened, file, changed, secrets }
}

describe('wardrobe against the local mock of the site contract', () => {
  it('an old sign-in keeps working, needs consent for the wardrobe, and the upgrade replaces the saved pair', async () => {
    const l = launcher()
    await l.accounts.signIn(null)
    const id = l.accounts.selected!
    expect(new URL(l.opened[0]!).searchParams.get('scope')).toBe('launcher:profile')
    const before = JSON.parse(readFileSync(l.file, 'utf8')) as { accounts: { encryptedRefreshToken: string }[] }

    await expect(l.wardrobe.list(id, 'skins', null)).rejects.toMatchObject({ code: 'WARDROBE_CONSENT_REQUIRED' })
    // /me and the rest of the old contract still work with the old grant.
    await expect(l.accounts.recheck(id)).resolves.toMatchObject({ profile: { nickname: 'Alex_99' } })

    await l.wardrobe.authorize(id)
    expect(new URL(l.opened[1]!).searchParams.get('scope')).toBe('launcher:profile launcher:wardrobe')
    const after = JSON.parse(readFileSync(l.file, 'utf8')) as { selected: string; accounts: { id: string; encryptedRefreshToken: string }[] }
    expect(after.selected).toBe(id)
    expect(after.accounts).toHaveLength(1)
    expect(after.accounts[0]!.encryptedRefreshToken).not.toBe(before.accounts[0]!.encryptedRefreshToken)

    const page = await l.wardrobe.list(id, 'skins', null)
    expect(page).toMatchObject({ accountId: id, kind: 'skins', hasProfile: true })
    expect(page.items).toHaveLength(20)
    expect(page.activeId).toBe(mock.wardrobes.get('mock-alex')!.activeSkin)
    expect(page.items.some((item) => item.model === 'slim')).toBe(true)
    const second = await l.wardrobe.list(id, 'skins', page.nextCursor)
    expect(second.items).toHaveLength(3)
    expect(second.nextCursor).toBeNull()
    expect(second.items.some((item) => item.height === 32)).toBe(true)

    const texture = await l.wardrobe.texture(id, 'skins', page.items[0]!.id, page.items[0]!.revision)
    expect(texture.dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(pngSize(Buffer.from(texture.dataUrl.split(',')[1]!, 'base64'))).toEqual({ width: 64, height: 64 })

    // The access token rotates through the refresh grant without losing the wardrobe scope.
    mock.expireAccess()
    await expect(l.wardrobe.list(id, 'capes', null)).resolves.toMatchObject({ activeId: null, items: [{ elytra: true }, { elytra: false }] })
  })

  it('wears and removes items with previousId, reports conflicts with the current state, and survives a restart', async () => {
    const l = launcher()
    await l.accounts.signIn(null)
    const id = l.accounts.selected!
    await l.wardrobe.authorize(id)
    const capes = await l.wardrobe.list(id, 'capes', null)
    const cape = capes.items[0]!.id
    await expect(l.wardrobe.select(id, 'capes', cape, null)).resolves.toEqual({ accountId: id, kind: 'capes', outcome: 'applied', state: { hasProfile: true, activeId: cape } })
    // Another device changed it meanwhile: the launcher still thinks nothing is worn.
    await expect(l.wardrobe.select(id, 'capes', capes.items[1]!.id, null)).resolves.toMatchObject({ outcome: 'conflict', state: { activeId: cape } })
    await expect(l.wardrobe.select(id, 'capes', null, cape)).resolves.toMatchObject({ outcome: 'applied', state: { activeId: null } })
    await expect(l.wardrobe.select(id, 'skins', '00000000-0000-4000-8000-000000000000', null)).resolves.toMatchObject({ outcome: 'missing', state: null })

    const skins = await l.wardrobe.list(id, 'skins', null)
    await l.wardrobe.select(id, 'skins', skins.items[3]!.id, skins.activeId)
    // A new launcher process reads the saved sign-in and sees the choice kept on the site.
    const restarted = new McWorldAccounts(new AccountStore(l.file, l.secrets), new McWorldApi(async () => undefined, fetch, mock.origin), () => undefined)
    const again = new WardrobeService(restarted, new McWorldApi(async () => undefined, fetch, mock.origin))
    await expect(again.list(id, 'skins', null)).resolves.toMatchObject({ activeId: skins.items[3]!.id })
  })

  it('keeps the old sign-in when consent is denied or granted by another account', async () => {
    const l = launcher()
    await l.accounts.signIn(null)
    const id = l.accounts.selected!
    const saved = readFileSync(l.file, 'utf8')

    mock.config.deny = true
    await expect(l.wardrobe.authorize(id)).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(readFileSync(l.file, 'utf8')).toBe(saved)

    mock.config.subject = 'mock-sasha'
    await expect(l.wardrobe.authorize(id)).rejects.toMatchObject({ code: 'WARDROBE_ACCOUNT_MISMATCH' })
    expect(readFileSync(l.file, 'utf8')).toBe(saved)
    await expect(l.accounts.recheck(id)).resolves.toMatchObject({ profile: { nickname: 'Alex_99' } })
    await expect(l.wardrobe.list(id, 'skins', null)).rejects.toMatchObject({ code: 'WARDROBE_CONSENT_REQUIRED' })
  })

  it('drops replies for an account that is no longer selected and reports an unavailable site', async () => {
    const l = launcher()
    await l.accounts.signIn(null)
    const alex = l.accounts.selected!
    await l.wardrobe.authorize(alex)
    mock.config.subject = 'mock-sasha'
    await l.accounts.signIn(null)
    const sasha = l.accounts.selected!
    expect(sasha).not.toBe(alex)
    await expect(l.wardrobe.list(alex, 'skins', null)).rejects.toMatchObject({ code: 'CANCELLED' })

    l.accounts.select(alex)
    mock.config.delayMs = 150
    const late = l.wardrobe.list(alex, 'skins', null)
    await new Promise((resolve) => setTimeout(resolve, 30))
    l.accounts.select(sasha)
    await expect(late).rejects.toMatchObject({ code: 'CANCELLED' })

    mock.config.delayMs = 0
    l.accounts.select(alex)
    mock.config.unavailable = true
    await expect(l.wardrobe.list(alex, 'skins', null)).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
  })
})
