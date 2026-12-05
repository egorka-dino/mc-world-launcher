import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { publicError } from '@shared/errors'
import type { IpcResult } from '@shared/ipc'
import type { SessionSummary } from '@shared/session'
import type { WardrobeCape, WardrobeKind, WardrobePage, WardrobeSkin } from '@shared/wardrobe'
import { createFakeBridge } from '@renderer/dev/fakeBridge'
import { WardrobeScreen } from '@renderer/screens/WardrobeScreen'

beforeAll(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const ALEX = '11111111-1111-4111-8111-111111111111'
const SASHA = '22222222-2222-4222-8222-222222222222'
const stamp = '2026-12-01T10:00:00.000Z'
const skin = (id: string, name: string, model: 'classic' | 'slim' = 'classic'): WardrobeSkin =>
  ({ id, name, model, width: 64, height: 64, revision: 1, createdAt: stamp, updatedAt: stamp })
const cape = (id: string, name: string, elytra = false): WardrobeCape =>
  ({ id, name, elytra, width: 64, height: 32, revision: 1, createdAt: stamp, updatedAt: stamp })
const forest = skin('aaaaaaaa-0000-4000-8000-000000000001', 'Лесной')
const sunset = skin('aaaaaaaa-0000-4000-8000-000000000002', 'Закат', 'slim')
const flame = cape('cccccccc-0000-4000-8000-000000000001', 'Пламя', true)

const session = (accountId: string | null, over: { needsLogin?: boolean; nickname?: string | null } = {}): SessionSummary => ({
  nickname: accountId ? (over.nickname === undefined ? 'Alex_99' : over.nickname) : 'Steve',
  uuid: null,
  activeAccountId: accountId,
  accounts: [ALEX, SASHA].map((id) => ({ id, displayName: id === ALEX ? 'Алекс' : 'Саша', nickname: id === ALEX ? 'Alex_99' : 'RedstoneCat', avatarUrl: null, needsLogin: id === accountId && Boolean(over.needsLogin) })),
})

function setup(pages: Partial<Record<WardrobeKind, Partial<WardrobePage>>> = {}) {
  const { bridge } = createFakeBridge()
  const list = vi.spyOn(bridge.wardrobe, 'list').mockImplementation(async (accountId, kind) => ({
    ok: true,
    value: {
      accountId, kind, hasProfile: true, nextCursor: null,
      activeId: kind === 'skins' ? forest.id : null,
      items: kind === 'skins' ? [forest, sunset] : [flame],
      ...pages[kind],
    } as never,
  }))
  vi.spyOn(bridge.wardrobe, 'texture').mockImplementation(async (accountId, kind, id, revision) =>
    ({ ok: true, value: { accountId, kind, id, revision, width: 64, height: kind === 'skins' ? 64 : 32, dataUrl: `data:image/png;base64,${id}` } }))
  const select = vi.spyOn(bridge.wardrobe, 'select')
  const onSkinChanged = vi.fn()
  const view = (value: SessionSummary) => <WardrobeScreen bridge={bridge} session={value} selected="1.21.1" accountHead={null} onSkinChanged={onSkinChanged} />
  return { bridge, list, select, onSkinChanged, view }
}

const tile = (name: RegExp | string) => screen.getByRole('button', { name })

describe('wardrobe screen', () => {
  it('shows the collection with the worn items, a front and back model, and no cape tile by default', async () => {
    const s = setup()
    render(s.view(session(ALEX)))
    expect((await screen.findByRole('button', { name: /Лесной/ })).getAttribute('aria-pressed')).toBe('true')
    expect(within(tile(/Лесной/)).getByText('Надето')).toBeTruthy()
    expect(within(tile(/Закат/)).getByText('Slim')).toBeTruthy()
    const model = await screen.findByRole('img', { name: /Модель игрока: Лесной/ })
    expect(model.querySelector('[data-model="classic"][data-layout="modern"]')).not.toBeNull()
    // 6 base boxes and 6 overlay boxes, 6 faces each.
    expect(model.querySelectorAll('.skin-face')).toHaveLength(72)
    await userEvent.click(screen.getByRole('button', { name: 'Плащи' }))
    expect((await screen.findByRole('button', { name: /Без плаща/ })).getAttribute('aria-pressed')).toBe('true')
    expect(within(tile(/Пламя/)).getByText('и элитры')).toBeTruthy()
    expect(s.list).toHaveBeenCalledWith(ALEX, 'skins', null)
    expect(s.list).toHaveBeenCalledWith(ALEX, 'capes', null)
  })

  it('tries items on before wearing them, then wears skin and cape with the shown previous ids', async () => {
    const s = setup()
    s.select.mockImplementation(async (accountId, kind, id) => ({ ok: true, value: { accountId, kind, outcome: 'applied', state: { hasProfile: true, activeId: id } } }))
    render(s.view(session(ALEX)))
    const ui = userEvent.setup()
    await ui.click(await screen.findByRole('button', { name: /Закат/ }))
    const model = await screen.findByRole('img', { name: /Закат/ })
    expect(model.querySelector('[data-model="slim"]')).not.toBeNull()
    expect(s.select).not.toHaveBeenCalled()
    await ui.click(screen.getByRole('button', { name: 'Плащи' }))
    await ui.click(await screen.findByRole('button', { name: /Пламя/ }))
    expect(await screen.findByRole('img', { name: /плащ Пламя/ })).toBeTruthy()
    expect(screen.getByText('Закат · Пламя')).toBeTruthy()

    await ui.click(screen.getByRole('button', { name: 'Надеть' }))
    expect(s.select.mock.calls).toEqual([[ALEX, 'skins', sunset.id, forest.id], [ALEX, 'capes', flame.id, null]])
    expect((await screen.findByRole('status')).textContent).toContain('Сохранено в профиле MC World.')
    expect(s.onSkinChanged).toHaveBeenCalledTimes(1)
    expect(within(tile(/Пламя/)).getByText('Надето')).toBeTruthy()

    // Taking the cape off is a selection of null.
    await ui.click(screen.getByRole('button', { name: /Без плаща/ }))
    await ui.click(screen.getByRole('button', { name: 'Снять плащ' }))
    expect(s.select).toHaveBeenLastCalledWith(ALEX, 'capes', null, flame.id)
    expect(s.onSkinChanged).toHaveBeenCalledTimes(1)
  })

  it('keeps the try-on after a conflict and marks what the site wears now', async () => {
    const s = setup()
    s.select.mockResolvedValue({ ok: true, value: { accountId: ALEX, kind: 'skins', outcome: 'conflict', state: { hasProfile: true, activeId: sunset.id } } })
    render(s.view(session(ALEX)))
    const ui = userEvent.setup()
    await ui.click(await screen.findByRole('button', { name: /Закат/ }))
    await ui.click(await screen.findByRole('button', { name: /Лесной/ }))
    // Choosing the worn skin again cancels the try-on; pick Закат and then another device wears Закат first.
    await ui.click(screen.getByRole('button', { name: /Закат/ }))
    await ui.click(screen.getByRole('button', { name: 'Надеть' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Образ изменили в другом месте')
    expect(within(tile(/Закат/)).getByText('Надето')).toBeTruthy()
    expect(s.onSkinChanged).not.toHaveBeenCalled()
  })

  it('asks for wardrobe consent, keeps the sign-in on refusal and loads after approval', async () => {
    const s = setup()
    s.list.mockResolvedValue({ ok: false, error: publicError('WARDROBE_CONSENT_REQUIRED') })
    const authorize = vi.spyOn(s.bridge.wardrobe, 'authorize').mockResolvedValueOnce({ ok: false, error: publicError('CANCELLED') })
    render(s.view(session(ALEX)))
    const ui = userEvent.setup()
    await ui.click(await screen.findByRole('button', { name: 'Разрешить доступ' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Доступ не выдан. Вход в аккаунт остался прежним.')
    expect(authorize).toHaveBeenCalledWith(ALEX)

    authorize.mockResolvedValueOnce({ ok: true, value: undefined })
    s.list.mockImplementation(async (accountId, kind) => ({ ok: true, value: { accountId, kind, hasProfile: true, activeId: null, items: kind === 'skins' ? [forest] : [], nextCursor: null } as never }))
    await ui.click(screen.getByRole('button', { name: 'Разрешить доступ' }))
    expect(await screen.findByRole('button', { name: /Лесной/ })).toBeTruthy()
  })

  it('covers the empty collection, a missing site profile, failures with retry and more pages', async () => {
    const s = setup({ skins: { items: [], activeId: null }, capes: { items: [], hasProfile: false } })
    render(s.view(session(ALEX)))
    expect(await screen.findByText(/В коллекции пока нет скинов/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Создать скин или плащ на сайте' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Плащи' }))
    expect(screen.getByText(/Сначала выбери ник на сайте/)).toBeTruthy()
    cleanup()

    const failing = setup()
    failing.list.mockResolvedValue({ ok: false, error: publicError('ACCOUNT_UNAVAILABLE') })
    render(failing.view(session(ALEX)))
    expect(await screen.findByText('Гардероб недоступен')).toBeTruthy()
    expect(screen.getByRole('img', { name: /Модель игрока/ })).toBeTruthy()
    failing.list.mockImplementation(async (accountId, kind) => ({
      ok: true,
      value: { accountId, kind, hasProfile: true, activeId: null, items: kind === 'skins' ? [forest] : [flame], nextCursor: kind === 'skins' ? 'next' : null } as never,
    }))
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('button', { name: /Лесной/ })).toBeTruthy()
    expect(failing.list).toHaveBeenCalledWith(ALEX, 'capes', null)
    failing.list.mockResolvedValueOnce({ ok: true, value: { accountId: ALEX, kind: 'skins', hasProfile: true, activeId: null, items: [sunset], nextCursor: null } as never })
    await userEvent.click(screen.getByRole('button', { name: 'Показать ещё' }))
    expect(await screen.findByRole('button', { name: /Закат/ })).toBeTruthy()
    expect(failing.list).toHaveBeenLastCalledWith(ALEX, 'skins', 'next')
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull()
  })

  it('shows the local profile and an expired session without asking the site', async () => {
    const s = setup()
    const { rerender } = render(s.view(session(null)))
    expect(screen.getByText(/доступны после входа в аккаунт/)).toBeTruthy()
    expect(screen.getByRole('img', { name: /Стандартный образ/ })).toBeTruthy()
    rerender(s.view(session(ALEX, { needsLogin: true })))
    expect(screen.getByText('Войди в аккаунт снова, чтобы открыть гардероб.')).toBeTruthy()
    expect(s.list).not.toHaveBeenCalled()
  })

  it('drops a late reply for the previous account and forgets its textures after a switch', async () => {
    const s = setup()
    let release!: (value: IpcResult<WardrobePage<'skins'>>) => void
    s.list.mockImplementation(async (accountId, kind) => {
      if (accountId === ALEX && kind === 'skins') return new Promise((resolve) => { release = resolve as never })
      return { ok: true, value: { accountId, kind, hasProfile: true, activeId: null, items: kind === 'skins' ? [sunset] : [], nextCursor: null } as never }
    })
    const { rerender } = render(s.view(session(ALEX)))
    await waitFor(() => expect(release).toBeDefined())
    rerender(s.view(session(SASHA)))
    expect(await screen.findByRole('button', { name: /Закат/ })).toBeTruthy()
    await act(async () => release({ ok: true, value: { accountId: ALEX, kind: 'skins', hasProfile: true, activeId: forest.id, items: [forest], nextCursor: null } }))
    expect(screen.queryByRole('button', { name: /Лесной/ })).toBeNull()
    expect(document.body.innerHTML).not.toContain(forest.id)
  })
})
