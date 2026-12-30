// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalServersState } from '@shared/externalServers'
import type { FriendsState } from '@shared/friends'
import { EMPTY_SERVER_LIST_STATE } from '@shared/servers'
import type { ServersTab } from '@shared/settings'
import { createFakeBridge } from '@renderer/dev/fakeBridge'
import { createFakeExternal } from '@renderer/dev/fakeExternal'
import { createFakeFriends } from '@renderer/dev/fakeFriends'
import PlayScreen from '@renderer/screens/PlayScreen'

beforeEach(() => {
  // jsdom has no native modal dialog implementation.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
})
afterEach(() => {
  cleanup()
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close
})

interface Options { tab?: ServersTab; friends?: string; external?: string; nickname?: string; running?: boolean }

async function open({ tab = 'world', friends = 'rows', external = 'list', nickname = 'Steve', running = false }: Options = {}) {
  const { bridge: base } = createFakeBridge({ kind: 'idle', install: 'installed' })
  const fakeFriends = createFakeFriends(friends), fakeExternal = createFakeExternal(external)
  const bridge = { ...base, friends: fakeFriends.friends, external: fakeExternal.external }
  const spies = {
    update: vi.spyOn(bridge.settings, 'update'),
    // The fake ones take seconds: they would end after the test file, when there is no window any more.
    playOwn: vi.spyOn(bridge.friends, 'playOwn').mockResolvedValue({ ok: true, value: undefined }), playFriend: vi.spyOn(bridge.friends, 'play').mockResolvedValue({ ok: true, value: undefined }),
    start: vi.spyOn(bridge.friends, 'start').mockImplementation(() => bridge.friends.state()), refreshFriends: vi.spyOn(bridge.friends, 'refresh'), refresh: vi.spyOn(bridge.external, 'refresh'),
    play: vi.spyOn(bridge.external, 'play').mockResolvedValue({ ok: true, value: undefined }), onNeedNickname: vi.fn(), onNavigate: vi.fn(), refreshServers: vi.fn(),
  }
  const settings = await base.settings.get(), friendsState = await bridge.friends.state(), externalState = await bridge.external.state()
  if (!settings.ok || !friendsState.ok || !externalState.ok) throw new Error('no state')
  function Screen() {
    const [f, setFriends] = useState<FriendsState>(friendsState.ok ? friendsState.value : (undefined as never))
    const [e, setExternal] = useState<ExternalServersState>(externalState.ok ? externalState.value : (undefined as never))
    useState(() => { fakeFriends.subscribe(setFriends); fakeExternal.subscribe(setExternal) })
    return (
      <PlayScreen
        bridge={bridge} game={running ? { kind: 'running', pid: 1, startedAt: Date.now() } : { kind: 'idle', install: 'installed' }} gameError={undefined} lastInstall="installed"
        session={{ nickname, uuid: nickname ? 'u' : null }} settings={settings.ok ? { ...settings.value, serversTab: tab } : undefined} versions={undefined} versionsError={undefined}
        updateSettings={bridge.settings.update} refreshVersions={vi.fn()} onOpenLogs={vi.fn()} onSettings={vi.fn()} onNeedNickname={spies.onNeedNickname}
        servers={EMPTY_SERVER_LIST_STATE} refreshServers={spies.refreshServers} friends={f} external={e} onNavigate={spies.onNavigate}
      />
    )
  }
  render(<Screen />)
  return { ...spies, user: userEvent.setup() }
}
const row = (name: string) => within(screen.getByRole('listitem', { name }))
const selected = () => screen.getByRole('tab', { selected: true }).textContent

describe('tabs of the servers panel', () => {
  it('open the saved tab, save the next one and lead the keyboard', async () => {
    const { user, update } = await open({ tab: 'local' })
    expect(selected()).toBe('Локальные')
    expect(screen.getByRole('tab', { selected: true }).getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel', { name: 'Локальные' }).id)
    await user.click(screen.getByRole('tab', { name: 'Внешние' }))
    expect(update).toHaveBeenLastCalledWith({ serversTab: 'external' })
    expect(selected()).toBe('Внешние')
    for (const [key, name] of [['{ArrowRight}', 'MC World'], ['{ArrowLeft}', 'Внешние'], ['{Home}', 'MC World'], ['{End}', 'Внешние'], ['{ArrowLeft}', 'Локальные']] as const) {
      await user.keyboard(key)
      expect(selected()).toBe(name)
      expect(document.activeElement?.textContent).toBe(name)
    }
    // One stop for Tab, then the content.
    expect(screen.getAllByRole('tab').map((t) => t.tabIndex)).toEqual([-1, 0, -1])
    await user.tab()
    expect(document.activeElement?.closest('[role=tabpanel]')).toBeTruthy()
  })

  it('the refresh button asks for the open tab', async () => {
    const { user, refresh, refreshFriends, refreshServers } = await open()
    await user.click(screen.getByRole('button', { name: 'Обновить список серверов' }))
    expect(refreshServers).toHaveBeenCalledOnce()
    const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Обновить список серверов' })
    await user.click(screen.getByRole('tab', { name: 'Локальные' }))
    refreshFriends.mockClear() // the poll of the opened tab
    await user.click(button())
    expect(refreshFriends).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('tab', { name: 'Внешние' }))
    await waitFor(() => expect(button().disabled).toBe(false))
    await user.click(button())
    expect(refresh).toHaveBeenLastCalledWith(true)
    expect(refreshServers).toHaveBeenCalledOnce()
  })
})

describe('«Локальные»', () => {
  it('own servers have power and Play, and use the actions of «Друзья»', async () => {
    const { user, start, playOwn } = await open({ tab: 'local' })
    const own = within(screen.getByRole('region', { name: 'Мои серверы' }))
    expect(own.getAllByRole('listitem').map((r) => r.getAttribute('aria-label'))).toEqual(['Обычный сервер', 'Модный сервер', 'Бумажный сервер'])
    await user.click(row('Модный сервер').getByRole('button', { name: 'Играть на своём сервере' }))
    expect(playOwn).toHaveBeenCalledOnce()
    await user.click(row('Бумажный сервер').getByRole('button', { name: 'Запустить сервер' }))
    expect(start).toHaveBeenCalledOnce()
  })

  it("friends' servers are played, and a code or link is added under them", async () => {
    const { user, playFriend } = await open({ tab: 'local', friends: 'running' })
    const theirs = within(screen.getByRole('region', { name: 'Серверы друзей' }))
    await user.click(theirs.getAllByRole('button', { name: /^Играть на сервере/ })[0]!)
    expect(playFriend).toHaveBeenCalledOnce()
    const field = theirs.getByRole<HTMLInputElement>('textbox')
    await user.type(field, 'нет{Enter}')
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'))
    expect(field.value).toBe('нет')
    expect(document.activeElement).toBe(field)
  })

  it('without own servers it offers to create one in «Друзья»', async () => {
    const { user, onNavigate } = await open({ tab: 'local', friends: 'empty' })
    await user.click(within(screen.getByRole('region', { name: 'Мои серверы' })).getByRole('button'))
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('friends')
  })
})

describe('«Внешние»', () => {
  it('a row tells the state, version, players and licence, and plays with one click', async () => {
    const { user, play } = await open({ tab: 'external' })
    const licensed = row('Только лицензия')
    expect(licensed.getByText('Работает')).toBeTruthy()
    expect(licensed.getByText('26.3')).toBeTruthy()
    expect(licensed.getByText('3/20').title).toBe('Играют: 3 из 20')
    expect(licensed.getByText('Нужна лицензия Minecraft')).toBeTruthy()
    expect(row('Большая сеть мини-игр').getByText('48K/200K').title).toBe('Играют: 48213 из 200000')
    expect(row('Школьный сервер').getByText('Не отвечает')).toBeTruthy()
    await user.click(row('Небесные острова').getByRole('button', { name: 'Играть на сервере Небесные острова' }))
    expect(play).toHaveBeenCalledExactlyOnceWith('play.skyblock.example')
  })

  it('asks for a nickname first and joins after it', async () => {
    const { user, play, onNeedNickname } = await open({ tab: 'external', nickname: '' })
    await user.click(screen.getByRole('button', { name: 'Играть на сервере Школьный сервер' }))
    expect(play).not.toHaveBeenCalled()
    await (onNeedNickname.mock.calls[0]![1] as () => Promise<unknown>)()
    expect(play).toHaveBeenCalledExactlyOnceWith('school.example')
  })

  it('Play is off while the game runs; the list can still be changed', async () => {
    await open({ tab: 'external', running: true })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Играть на сервере Школьный сервер' }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Действия: Школьный сервер' }).disabled).toBe(false)
  })

  it('adds an address with Enter; a wrong or a second one is explained and stays in the field', async () => {
    const { user } = await open({ tab: 'external' })
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Адрес сервера' })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Добавить' }).disabled).toBe(true)
    await user.type(field, 'a b{Enter}')
    expect((await screen.findByRole('alert')).textContent).toContain('Адрес не подходит')
    expect(field.value).toBe('a b')
    await user.clear(field)
    expect(screen.queryByRole('alert')).toBeNull()
    await user.type(field, 'SCHOOL.example{Enter}')
    expect((await screen.findByRole('alert')).textContent).toContain('Этот сервер уже есть')
    await user.clear(field)
    await user.type(field, 'New.example:25570')
    await user.click(screen.getByRole('button', { name: 'Добавить' }))
    expect(await screen.findByRole('listitem', { name: 'new.example:25570' })).toBeTruthy()
    expect(field.value).toBe('')
    expect(document.activeElement).toBe(field)
  })

  it('changes the name with the keyboard', async () => {
    const { user } = await open({ tab: 'external' })
    screen.getByRole('button', { name: 'Действия: Школьный сервер' }).focus()
    await user.keyboard('{Enter}{ArrowDown}{Enter}')
    const dialog = within(screen.getByRole('dialog'))
    const name = dialog.getByRole('textbox')
    expect(dialog.getByRole<HTMLSelectElement>('combobox').selectedOptions[0]!.textContent).toBe('Автоматически (1.20.1)')
    await user.clear(name)
    await user.type(name, 'Школа{Enter}')
    expect(await screen.findByRole('listitem', { name: 'Школа' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('removes a server only after a confirmation', async () => {
    const { user } = await open({ tab: 'external' })
    const ask = async () => {
      await user.click(screen.getByRole('button', { name: 'Действия: Школьный сервер' }))
      await user.click(screen.getByRole('menuitem', { name: 'Убрать сервер' }))
      return within(screen.getByRole('dialog'))
    }
    await user.click((await ask()).getByRole('button', { name: 'Отмена' }))
    expect(screen.getByRole('listitem', { name: 'Школьный сервер' })).toBeTruthy()
    await user.click((await ask()).getByRole('button', { name: 'Убрать сервер' }))
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Школьный сервер' })).toBeNull())
  })

  it('shows loading, empty, unreadable list and a refused join', async () => {
    await open({ tab: 'external', external: 'loading' })
    expect(screen.getByRole('tabpanel').querySelector('[role=status]')?.textContent).not.toBe('')
    cleanup()
    await open({ tab: 'external', external: 'empty' })
    expect(screen.getByText('Пока пусто')).toBeTruthy()
    cleanup()
    await open({ tab: 'external', external: 'failed' })
    expect(screen.getByRole('alert').textContent).toBe('Список серверов Minecraft не читается.')
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0)
    cleanup()
    await open({ tab: 'external', external: 'refused' })
    const button = row('Только лицензия').getByRole('button', { name: /^Играть/ })
    expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toBe('Сервер не пустил: нужна лицензия Minecraft.')
    expect(row('Школьный сервер').getByRole('alert').textContent).toBe('Войти не получилось. Возможно, нужна лицензия Minecraft.')
  })
})
