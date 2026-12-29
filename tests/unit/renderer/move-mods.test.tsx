// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { publicError } from '../../../src/shared/errors'
import type { GameState } from '../../../src/shared/lifecycle'
import type { ModMove, ModMoveOffer, MovingMod } from '../../../src/shared/mods'
import { createFakeBridge } from '../../../src/renderer/dev/fakeBridge'
import PlayScreen from '../../../src/renderer/screens/PlayScreen'

// jsdom has no dialogs.
beforeAll(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
})
afterEach(cleanup)
const ok = <T,>(value: T) => ({ ok: true as const, value })
const mod = (id: string, state: MovingMod['state'], enabled = true): MovingMod => ({ id, title: id, icon: null, enabled, state })
const PLAN: ModMove = { from: '26.3', sources: ['26.3'], items: [mod('Sodium', 'ready'), mod('Minimap', 'ready', false), mod('Mod Menu', 'later')], needs: ['Cloth Config'], shaders: ['Complementary'] }
const DONE: ModMove = { ...PLAN, items: [mod('Sodium', 'moved'), mod('Minimap', 'clash', false), mod('Mod Menu', 'later')] }

async function open(offers: Record<string, ModMoveOffer | null>, destination: 'home' | 'catalog' = 'home', game: GameState = { kind: 'idle', install: 'installed' }) {
  const { bridge } = createFakeBridge(game), current = { ...offers }
  const offer = vi.spyOn(bridge.mods, 'moveOffer').mockImplementation(async (version) => ok(current[version] ?? null))
  const plan = vi.spyOn(bridge.mods, 'movePlan').mockResolvedValue(ok(PLAN)), move = vi.spyOn(bridge.mods, 'move').mockImplementation(async (version) => { current[version] = null; return ok(DONE) })
  const hide = vi.spyOn(bridge.mods, 'hideMove').mockImplementation(async (version) => { current[version] = { ...current[version]!, ready: [] }; return ok(undefined) })
  const first = await bridge.settings.get(), session = await bridge.session.get()
  if (!first.ok || !session.ok) throw new Error('no settings')
  const view = (selectedVersion: string) => (
    <PlayScreen bridge={bridge} settings={{ ...first.value, selectedVersion }} session={session.value} game={game} gameError={undefined} lastInstall="installed" versionsError={undefined} destination={destination}
      versions={{ items: ['26.4', '26.3'].map((id) => ({ id, supported: true, releaseTime: '', install: 'installed' as const })), source: 'network', fetchedAt: 1 }}
      updateSettings={async () => ok(first.value)} refreshVersions={() => undefined} onSettings={() => undefined} onNeedNickname={() => undefined} onOpenLogs={() => undefined} />
  )
  const { rerender } = render(view('26.4'))
  await waitFor(() => expect(offer).toHaveBeenCalled())
  return { bridge, offer, plan, move, hide, show: (version: string) => rerender(view(version)) }
}
const FIRST: ModMoveOffer = { from: '26.3', first: true, ready: ['Sodium', 'Minimap'] }
const group = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((item) => item.textContent)
const rest = (name: string) => screen.getByText(`${name}:`).parentElement!.textContent
const click = (name: string) => userEvent.click(screen.getByRole('button', { name }))

describe('the offer to move the mods', () => {
  it('stands above Play, belongs to one version, and goes away for good', async () => {
    const m = await open({ '26.4': FIRST })
    expect(await screen.findByText('Моды с 26.3 можно перенести на 26.4')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Играть' }).disabled).toBe(false)
    m.show('26.3')
    await waitFor(() => expect(screen.queryByText(/можно перенести/)).toBeNull())
    m.show('26.4')
    await screen.findByText(/можно перенести/)
    await click('Больше не предлагать')
    await waitFor(() => expect(screen.queryByText(/можно перенести/)).toBeNull())
    expect(m.hide).toHaveBeenCalledWith('26.4')
  })

  it('names what has come out later, and is silent when there is nothing or the game is open', async () => {
    await open({ '26.4': { from: '26.3', first: false, ready: ['Iris', 'Mod Menu'] } })
    expect(await screen.findByText('Вышли моды для 26.4: Iris, Mod Menu')).toBeTruthy()
    cleanup()
    await open({ '26.4': { from: '26.3', first: false, ready: [] } })
    expect(screen.queryByRole('button', { name: 'Посмотреть' })).toBeNull()
    cleanup()
    await open({ '26.4': FIRST }, 'home', { kind: 'running', startedAt: 0 } as GameState)
    expect(screen.queryByRole('button', { name: 'Посмотреть' })).toBeNull()
  })

  it('shows what comes and what does not, moves only after a yes, and tells the result', async () => {
    const m = await open({ '26.4': FIRST })
    await userEvent.click(await screen.findByRole('button', { name: 'Посмотреть' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Перенести моды с 26.3 на 26.4' }))
    await dialog.findByText('Перенесутся')
    expect(group('Перенесутся')).toEqual(['Sodium', 'MinimapВыключен', 'Cloth ConfigНужен другим модам', 'ComplementaryШейдер'])
    expect(rest('Ещё не вышли для 26.4')).toBe('Ещё не вышли для 26.4: Mod Menu')
    expect([dialog.queryByLabelText('Откуда'), m.move.mock.calls.length]).toEqual([null, 0])
    await click('Перенести')
    await dialog.findByText('Перенесены')
    expect([m.move.mock.calls, rest('Не подошли к другим модам')]).toEqual([[['26.4', '26.3']], 'Не подошли к другим модам: Minimap'])
    await userEvent.click(dialog.getByRole('button', { name: 'Закрыть' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(/можно перенести/)).toBeNull()
  })

  it('takes another version, and has nothing to press when no mod is ready', async () => {
    const m = await open({ '26.4': FIRST })
    m.plan.mockImplementation(async (_version, from) => ok({ ...PLAN, sources: ['26.3', '26.2'], ...(from === '26.2' ? { from, items: [mod('Mod Menu', 'later')], needs: [], shaders: [] } : {}) }))
    await userEvent.click(await screen.findByRole('button', { name: 'Посмотреть' }))
    await userEvent.selectOptions(await screen.findByLabelText('Откуда'), '26.2')
    await screen.findByRole('button', { name: 'Закрыть' })
    expect(screen.queryByRole('button', { name: 'Перенести' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Перенести моды с 26.2 на 26.4' })).toBeTruthy()
  })

  it('without the network says so and tries again; a failure keeps the list', async () => {
    const m = await open({ '26.4': FIRST })
    m.plan.mockResolvedValueOnce({ ok: false, error: publicError('NETWORK_OFFLINE') })
    m.move.mockResolvedValueOnce({ ok: false, error: publicError('DISK_FULL') })
    await userEvent.click(await screen.findByRole('button', { name: 'Посмотреть' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Нет интернета')
    await click('Повторить')
    await screen.findByText('Перенесутся')
    await click('Перенести')
    expect((await screen.findByRole('alert')).textContent).toContain('На диске нет места')
    expect(group('Перенесутся')).toHaveLength(4)
    await click('Повторить')
    expect(await screen.findByText('Перенесены')).toBeTruthy()
  })

  it('can be stopped on the way', async () => {
    const m = await open({ '26.4': FIRST })
    let end: (value: never) => void = () => undefined
    m.move.mockImplementation(() => new Promise((resolve) => { end = resolve }))
    const stop = vi.spyOn(m.bridge.mods, 'stopMove').mockImplementation(async () => { end({ ok: false, error: publicError('CANCELLED') } as never); return ok(undefined) })
    await userEvent.click(await screen.findByRole('button', { name: 'Посмотреть' }))
    await screen.findByText('Перенесутся')
    await click('Перенести')
    await click('Отменить')
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Перенести' }).disabled).toBe(false))
    expect([stop.mock.calls.length, screen.queryByRole('alert')]).toEqual([1, null])
  })
})

it('is in «Установленные» even when nothing is offered, and the list there changes after a move', async () => {
  const m = await open({ '26.4': { from: '26.3', first: false, ready: [] } }, 'catalog'), list = vi.spyOn(m.bridge.mods, 'list')
  await userEvent.click(await screen.findByRole('button', { name: 'Установленные' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Перенести моды с 26.3' }))
  await screen.findByText('Перенесутся')
  list.mockClear()
  await click('Перенести')
  await screen.findByText('Перенесены')
  await waitFor(() => expect(list).toHaveBeenCalled())
  await click('Закрыть')
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Перенести моды с 26.3' })).toBeNull())
})
