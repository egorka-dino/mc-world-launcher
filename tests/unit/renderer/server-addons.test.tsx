// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { publicError } from '../../../src/shared/errors'
import type { FriendsState } from '../../../src/shared/friends'
import { createFakeBridge } from '../../../src/renderer/dev/fakeBridge'
import { createFakeFriends } from '../../../src/renderer/dev/fakeFriends'
import { FriendsScreen } from '../../../src/renderer/screens/FriendsScreen'

let unsubscribe: (() => void) | undefined
afterEach(() => {
  unsubscribe?.()
  cleanup()
})

async function open(scenario: string) {
  const { friends, subscribe } = createFakeFriends(scenario)
  const bridge = { ...createFakeBridge().bridge, friends }
  const change = vi.spyOn(friends, 'addonChange'), restart = vi.spyOn(friends, 'restart')
  const first = await friends.state()
  if (!first.ok) throw new Error('no state')
  const view = (state: FriendsState) => <FriendsScreen bridge={bridge} friends={state} gameLocked={false} onNeedNickname={() => undefined} />
  const { rerender } = render(view(first.value))
  let state = first.value
  unsubscribe = subscribe((next) => rerender(view((state = next))))
  return { friends, change, restart, state: () => state }
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const installed = () => screen.findByRole('list', { name: 'Установленные' })
const row = async (name: string) => within(within(await installed()).getByText(name, { selector: 'strong' }).closest('li')!)

describe('plugins and mods of an own server', () => {
  it('counts them in the row and has no button on Vanilla', async () => {
    const { state } = await open('host')
    const withAddons = state().servers.filter((s) => s.addons)
    expect(screen.getAllByRole('button', { name: /^(Плагины|Моды) · \d+$/ })).toHaveLength(withAddons.length)
    expect(withAddons.length).toBeLessThan(state().servers.length)
  })

  it('opens instead of the list and gives the focus back to the button', async () => {
    await open('host')
    await userEvent.click(button('Моды · 3'))
    expect(screen.getByRole('heading', { level: 1, name: 'Моды' })).toBeTruthy()
    expect(document.activeElement).toBe(button('Назад'))
    await userEvent.click(button('Назад'))
    expect(document.activeElement).toBe(button('Моды · 3'))
  })

  it('a switch turns a mod off and on, keeps the focus, and the bin removes it', async () => {
    const { change } = await open('host')
    await userEvent.click(button('Моды · 3'))
    const toggle = (await row('Lithium')).getByRole<HTMLInputElement>('switch', { name: 'Включить Lithium' })
    await userEvent.click(toggle)
    await waitFor(() => expect(toggle.checked).toBe(false))
    expect(document.activeElement).toBe(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-disabled')).toBe('false'))
    await userEvent.click(toggle)
    await waitFor(() => expect(toggle.checked).toBe(true))
    await waitFor(() => expect(toggle.getAttribute('aria-disabled')).toBe('false'))
    await userEvent.click(button('Удалить Lithium'))
    await waitFor(() => expect(screen.queryByText('Lithium')).toBeNull())
    expect(document.activeElement).toBe(button('Установленные'))
    expect(change.mock.calls.map(([, request]) => request.action)).toEqual(['disable', 'enable', 'remove'])
  })

  it('marks what friends need too', async () => {
    await open('host')
    await userEvent.click(button('Моды · 3'))
    expect((await row('Architectury API')).getByText('Нужен и друзьям')).toBeTruthy()
    expect((await row('Lithium')).queryByText('Нужен и друзьям')).toBeNull()
  })

  it('has no switch or bin for what the launcher installs, and no bin for the files of the owner', async () => {
    await open('running')
    await userEvent.click(button('Плагины · 5'))
    const mobs = await row('BetterMob')
    expect(mobs.getByText('Ставит лаунчер')).toBeTruthy()
    expect([mobs.queryByRole('switch'), mobs.queryByRole('button')]).toEqual([null, null])
    const own = await row('Мой плагин')
    expect(own.getByRole('switch')).toBeTruthy()
    expect(own.queryByRole('button', { name: /Удалить/ })).toBeNull()
  })

  it('installs from Modrinth, and on a running server offers the restart', async () => {
    const { restart, change } = await open('running')
    await userEvent.click(button('Моды · 3'))
    await installed()
    await userEvent.click(button('На Modrinth'))
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск' }), 'ferrite')
    await waitFor(() => expect(screen.queryByText('Lithium')).toBeNull())
    await userEvent.click(await screen.findByRole('button', { name: 'Установить FerriteCore' }))
    expect(await screen.findByText('Установлен')).toBeTruthy()
    expect(change).toHaveBeenCalledTimes(1)
    await userEvent.click(await screen.findByRole('button', { name: 'Перезапустить' }))
    expect(restart).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByText('Заработает после перезапуска')).toBeNull(), { timeout: 5_000 })
  })

  it('says when nothing is found and when a file does not fit', async () => {
    await open('host')
    await userEvent.click(button('Моды · 3'))
    await userEvent.click(button('Файл'))
    expect((await screen.findByRole('alert')).textContent).toContain('Этот файл сюда не подходит')
    await userEvent.click(button('На Modrinth'))
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск' }), 'zzz')
    expect(await screen.findByText('Ничего не найдено')).toBeTruthy()
  })

  it('a list that could not be read can be read again', async () => {
    const { friends } = await open('host')
    vi.spyOn(friends, 'addons').mockResolvedValueOnce({ ok: false, error: publicError('UNKNOWN') })
    await userEvent.click(button('Моды · 3'))
    await userEvent.click(await screen.findByRole('button', { name: 'Повторить' }))
    expect(await installed()).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('after a failed start turns off the guilty mod, or leads to the list and the log', async () => {
    const { change } = await open('crashed')
    expect(screen.getByText(/Сервер не запустился из-за «Lithium»/)).toBeTruthy()
    // The other server failed too, and nobody knows why: nothing is offered to be turned off.
    expect(screen.getAllByRole('button', { name: /^Выключить / })).toHaveLength(1)
    expect(button('Открыть плагины')).toBeTruthy()
    await userEvent.click(button('Выключить Lithium'))
    await waitFor(() => expect(screen.queryByText(/из-за «Lithium»/)).toBeNull())
    expect(change.mock.calls[0]![1]).toEqual({ action: 'disable', file: 'Lithium.jar' })
  })
})
