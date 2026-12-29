// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { publicError } from '../../../src/shared/errors'
import type { PublicError } from '../../../src/shared/errors'
import type { LauncherBridge } from '../../../src/shared/ipc'
import type { GameState } from '../../../src/shared/lifecycle'
import type { SkippedMod } from '../../../src/shared/mods'
import { gamesText } from '../../../src/renderer/components/SkippedMods'
import { createFakeBridge } from '../../../src/renderer/dev/fakeBridge'
import { createFakeFriends } from '../../../src/renderer/dev/fakeFriends'
import { FriendsScreen } from '../../../src/renderer/screens/FriendsScreen'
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
const MODS: SkippedMod[] = [
  { key: 'a', name: 'Fabric API', reason: 'version', games: [{ from: '26.3', to: '26.3' }] },
  { key: 'b', name: 'Mod Menu', reason: 'needs', games: [], needs: 'Fabric API' },
  { key: 'c', name: 'Странный', reason: 'version', games: [] },
  { key: 'd', name: 'Castle Blocks', reason: 'off', games: [] },
]

async function play(mods: SkippedMod[] | ((version: string) => SkippedMod[]), game: GameState = { kind: 'idle', install: 'installed' }) {
  const { bridge } = createFakeBridge(game)
  const skipped = vi.spyOn(bridge.mods, 'skipped').mockImplementation(async (version) => ok(typeof mods === 'function' ? mods(version) : mods))
  const first = await bridge.settings.get(), session = await bridge.session.get()
  if (!first.ok || !session.ok) throw new Error('no settings')
  const view = (selectedVersion: string, state = game) => (
    <PlayScreen bridge={bridge} settings={{ ...first.value, selectedVersion }} session={session.value} game={state} gameError={undefined} lastInstall="installed" versionsError={undefined}
      versions={{ items: ['26.4', '26.3'].map((id) => ({ id, supported: true, releaseTime: '', install: 'installed' as const })), source: 'network', fetchedAt: 1 }}
      updateSettings={async () => ok(first.value)} refreshVersions={() => undefined} onSettings={() => undefined} onNeedNickname={() => undefined} onOpenLogs={() => undefined} />
  )
  const { rerender } = render(view('26.4'))
  return { bridge, skipped, show: (version: string, state?: GameState) => rerender(view(version, state)) }
}
const badge = () => screen.queryByRole('button', { name: /^Игра запустится без этих модов/ })

describe('the mods a version starts without', () => {
  it('are counted beside Play before the start, and listed with their versions', async () => {
    await play(MODS)
    await userEvent.click(await screen.findByRole('button', { name: 'Игра запустится без этих модов: 4' }))
    const list = within(screen.getByRole('dialog', { name: /^Игра запустится/ }))
    expect(list.getByRole('heading', { name: 'Не включатся в 26.4' })).toBeTruthy()
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Fabric APIДля 26.3', 'Mod MenuНе работает без «Fabric API»', 'СтранныйНе для 26.4', 'Castle BlocksВыключенВключить'])
    await userEvent.keyboard('{Escape}')
    expect(document.activeElement).toBe(badge())
  })

  it('are not there when the game takes them all, and follow the chosen version', async () => {
    const { skipped, show } = await play((version) => (version === '26.4' ? MODS : []))
    await screen.findByRole('button', { name: /^Игра запустится/ })
    show('26.3')
    expect(badge()).toBeNull()
    await waitFor(() => expect(skipped).toHaveBeenLastCalledWith('26.3'))
    expect(badge()).toBeNull()
    show('26.4')
    await waitFor(() => expect(badge()).toBeTruthy())
    show('26.4', { kind: 'running', pid: 1, startedAt: 1 })
    expect(badge()).toBeNull()
  })

  it('are asked about again when the window comes to the front', async () => {
    let mods: SkippedMod[] = []
    await play(() => mods)
    expect(badge()).toBeNull()
    mods = MODS.slice(0, 1)
    window.dispatchEvent(new Event('focus'))
    expect(await screen.findByRole('button', { name: 'Игра запустится без этих модов: 1' })).toBeTruthy()
  })

  it('one the player has turned off can be turned on', async () => {
    const { bridge } = await play(MODS), turnOn = vi.spyOn(bridge.mods, 'turnOn').mockResolvedValue(ok(MODS.slice(0, 3)))
    await userEvent.click(await screen.findByRole('button', { name: /^Игра запустится/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Включить Castle Blocks' }))
    expect(turnOn).toHaveBeenCalledWith('26.4', 'd')
    await waitFor(() => expect(screen.queryByText('Castle Blocks')).toBeNull())
  })

  it('are described in words', () => {
    expect([
      [{ from: '26.4', to: null }], [{ from: null, to: '26.3' }], [{ from: null, to: null, before: '26.4' }], [{ from: '26.1', to: null, before: '27' }], [{ from: '26.1', to: '26.3' }], [{ from: '26.2', to: '26.2' }, { from: '26.3', to: '26.3' }],
    ].map(gamesText)).toEqual(['26.4 и новее', '26.3 и старше', 'версий до 26.4', 'версий от 26.1 до 27', '26.1–26.3', '26.2, 26.3'])
  })
})

describe('the game did not start because of a mod', () => {
  const failed = (error: PublicError): GameState => ({ kind: 'error', error, retry: 'play' })
  it('names it and turns it off', async () => {
    const { bridge } = await play([], failed(publicError('MOD_FAILED', { name: 'Castle Blocks' }))), off = vi.spyOn(bridge.mods, 'turnOffBroken')
    expect(screen.getByText('Игра не запустилась из-за «Castle Blocks»')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Играть' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Выключить' }))
    expect(off).toHaveBeenCalledOnce()
  })
  it('after an update goes back to the versions before it, with one button', async () => {
    const { bridge } = await play([], failed(publicError('UPDATE_FAILED', { code: 1 }))), back = vi.spyOn(bridge.mods, 'restorePrevious')
    expect(screen.getByText('Игра не запустилась после обновления модов')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Выключить' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Вернуть прежние версии' }))
    expect(back).toHaveBeenCalledOnce()
  })
  it('has nothing to turn off when the mod is not known', async () => {
    await play([], failed(publicError('GAME_CRASHED', { code: 1 })))
    expect(screen.getByText('Игра закрылась с ошибкой (код 1)')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Выключить' })).toBeNull()
  })
})

describe('a file for another Minecraft on an own server', () => {
  async function choose(scenario: string, open: string) {
    const { friends, subscribe } = createFakeFriends(scenario), bridge: LauncherBridge = { ...createFakeBridge().bridge, friends }, state = await friends.state()
    if (!state.ok) throw new Error('no state')
    const view = (value: typeof state.value) => <FriendsScreen bridge={bridge} friends={value} gameLocked={false} onNeedNickname={() => undefined} />
    const { rerender } = render(view(state.value))
    subscribe((next) => rerender(view(next)))
    const change = vi.spyOn(friends, 'addonChange'), anyway = vi.spyOn(friends, 'addonFileAnyway')
    await userEvent.click(screen.getByRole('button', { name: open }))
    await userEvent.click(await screen.findByRole('button', { name: 'Файл' }))
    const dialog = await screen.findByRole('dialog', { hidden: true })
    return { change, anyway, dialog, press: (name: string) => userEvent.click(within(dialog).getByRole('button', { name, hidden: true })) }
  }

  it('is asked about: the build that fits is installed', async () => {
    const { change, dialog, press } = await choose('wrong', 'Моды · 3')
    expect(within(dialog).getByText('Этот мод для 26.4, а сервер 26.3')).toBeTruthy()
    await press('Поставить для 26.3')
    expect(change).toHaveBeenCalledWith(expect.any(String), { action: 'install', project: 'uXXizFIs' })
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull()
  })

  it('or it is added all the same, or nothing happens', async () => {
    const first = await choose('wrong-plugin', 'Плагины · 5')
    expect(within(first.dialog).getByText('Этот плагин для 26.4 и новее, а сервер 26.3')).toBeTruthy()
    expect(within(first.dialog).queryByRole('button', { name: /^Поставить/, hidden: true })).toBeNull()
    await first.press('Отмена')
    expect([screen.queryByRole('dialog', { hidden: true }), first.anyway.mock.calls.length, first.change.mock.calls.length]).toEqual([null, 0, 0])
    await userEvent.click(screen.getByRole('button', { name: 'Файл' }))
    await userEvent.click(within(await screen.findByRole('dialog', { hidden: true })).getByRole('button', { name: 'Всё равно добавить', hidden: true }))
    expect(first.anyway).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.getAllByText('Chunky')).toHaveLength(2))
  })
})
