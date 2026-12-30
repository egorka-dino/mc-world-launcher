// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FriendsState } from '../../../src/shared/friends'
import type { LauncherBridge } from '../../../src/shared/ipc'
import { createFakeFriends } from '../../../src/renderer/dev/fakeFriends'
import { FriendsScreen } from '../../../src/renderer/screens/FriendsScreen'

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

async function open(scenario = 'rows') {
  const { friends, subscribe } = createFakeFriends(scenario)
  const bridge = { friends } as LauncherBridge
  const result = await friends.state()
  if (!result.ok) throw new Error('no state')
  const view = (state: FriendsState) => <FriendsScreen bridge={bridge} friends={state} gameLocked={false} onNeedNickname={() => undefined} />
  const { rerender } = render(view(result.value))
  subscribe((state) => rerender(view(state)))
  return friends
}

it('keeps the code, add-ons, power, play and actions in the same order on every server', async () => {
  await open()
  for (const [server, code, label, count] of [
    ['Обычный сервер', 'T6BN-4HXA', 'На Vanilla нельзя поставить моды и плагины', ''],
    ['Модный сервер', 'P9MX-R4TA', 'Моды · 0', '0'],
    ['Бумажный сервер', 'W3KD-8NQZ', 'Плагины · 3', '3'],
  ] as const) {
    const row = within(screen.getByRole('listitem', { name: server }))
    const addon = row.getByRole<HTMLButtonElement>('button', { name: label })
    expect(row.getAllByRole('button')).toEqual([
      row.getByRole('button', { name: 'Поделиться' }),
      row.getByRole('button', { name: code }),
      addon,
      row.getByRole('button', { name: 'Запустить сервер' }),
      row.getByRole('button', { name: 'Играть на своём сервере' }),
      row.getByRole('button', { name: `Действия: ${server}` }),
    ])
    expect(addon.disabled).toBe(count === '')
    expect(addon.textContent).toBe(count)
    expect(row.getByRole('tooltip', { name: label })).toBeDefined()
    expect(Boolean(addon.querySelector('.hosted-addon-count-installed'))).toBe(count === '3')
  }
})

it('navigates and dismisses the menu with keyboard or outside click', async () => {
  await open()
  const user = userEvent.setup()
  const trigger = screen.getByRole('button', { name: 'Действия: Модный сервер' })
  trigger.focus()
  await user.keyboard('{ArrowDown}')
  const menu = within(screen.getByRole('menu'))
  const access = menu.getByRole('menuitemcheckbox', { checked: true })
  const remove = menu.getByRole('menuitem', { name: 'Убрать сервер' })
  expect(document.activeElement).toBe(access)
  await user.keyboard('{ArrowUp}')
  expect(document.activeElement).toBe(remove)
  await user.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(access)
  await user.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(menu.getByRole('menuitem', { name: 'Настройки сервера' }))
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  await user.keyboard('{ArrowUp}')
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Убрать сервер' }))
  await user.keyboard('{Tab}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(within(screen.getByRole('listitem', { name: 'Бумажный сервер' })).getByRole('button', { name: 'Поделиться' }))
  await user.click(trigger)
  await user.click(screen.getByRole('heading', { name: 'Друзья' }))
  expect(screen.queryByRole('menu')).toBeNull()
})

it('toggles site access and keeps the existing removal confirmation', async () => {
  const friends = await open()
  const site = vi.spyOn(friends, 'site')
  const remove = vi.spyOn(friends, 'remove')
  const user = userEvent.setup()
  const trigger = screen.getByRole('button', { name: 'Действия: Бумажный сервер' })
  await user.click(trigger)
  await user.click(screen.getByRole('menuitemcheckbox', { checked: false, name: 'Доступ с сайта' }))
  expect(site.mock.calls[0]?.[1]).toBe(true)
  expect(document.activeElement).toBe(trigger)
  expect(within(screen.getByRole('listitem', { name: 'Бумажный сервер' })).getByTitle('Доступ с сайта: Включён')).toBeDefined()
  await user.click(trigger)
  expect(screen.getByRole('menuitemcheckbox', { checked: true, name: 'Доступ с сайта' })).toBeDefined()
  await user.click(screen.getByRole('menuitem', { name: 'Убрать сервер' }))
  expect(remove).not.toHaveBeenCalled()
  const dialog = within(screen.getByRole('dialog', { name: 'Убрать сервер' }))
  await user.click(dialog.getByRole('button', { name: 'Убрать сервер' }))
  expect(remove).toHaveBeenCalledOnce()
  expect(screen.queryByRole('listitem', { name: 'Бумажный сервер' })).toBeNull()
})

it('keeps actions available according to the server state', async () => {
  const friends = await open('running')
  const play = vi.spyOn(friends, 'playOwn')
  const stop = vi.spyOn(friends, 'stop')
  const user = userEvent.setup()
  const row = within(screen.getByRole('listitem', { name: 'Сервер Steve' }))
  const power = row.getByRole('button', { name: 'Остановить сервер', pressed: true })
  await user.click(row.getByRole('button', { name: 'Играть на своём сервере' }))
  expect(play).toHaveBeenCalledOnce()
  await user.click(row.getByRole('button', { name: 'Действия: Сервер Steve' }))
  expect(screen.getByRole('menuitem', { name: 'Настройки сервера' }).getAttribute('aria-disabled')).toBe('true')
  await user.keyboard('{Escape}')
  await user.click(power)
  expect(stop).toHaveBeenCalledOnce()
  const menu = row.getByRole('button', { name: 'Действия: Сервер Steve' })
  await user.click(menu)
  expect(screen.getByRole('menuitem', { name: 'Убрать сервер' }).getAttribute('aria-disabled')).toBe('true')
})
