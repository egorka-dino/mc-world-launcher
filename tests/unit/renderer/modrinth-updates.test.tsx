// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FriendsState } from '../../../src/shared/friends'
import { createFakeBridge } from '../../../src/renderer/dev/fakeBridge'
import { createFakeFriends } from '../../../src/renderer/dev/fakeFriends'
import { CatalogScreen } from '../../../src/renderer/screens/CatalogScreen'
import { FriendsScreen } from '../../../src/renderer/screens/FriendsScreen'

beforeAll(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
})
let unsubscribe: (() => void) | undefined
afterEach(() => { unsubscribe?.(); cleanup() })
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })

async function open(scenario: string) {
  const { friends, subscribe } = createFakeFriends(scenario), bridge = { ...createFakeBridge().bridge, friends }
  const first = await friends.state()
  if (!first.ok) throw new Error('no state')
  const view = (state: FriendsState) => <FriendsScreen bridge={bridge} friends={state} gameLocked={false} onNeedNickname={() => undefined} />
  const { rerender } = render(view(first.value))
  unsubscribe = subscribe((next) => rerender(view(next)))
  await userEvent.click(button('Моды · 3'))
  return friends
}
const row = async (name: string) => within((await within(await screen.findByRole('list', { name: 'Установленные' })).findByText(name, { selector: 'strong' })).closest('li')!)

describe('newer versions on an own server', () => {
  it('has no button when there is nothing new, and no way back without a copy', async () => {
    await open('host')
    await row('Lithium')
    expect(screen.queryByRole('button', { name: 'Обновить всё' })).toBeNull()
    expect(screen.queryByRole('button', { name: /из копии/ })).toBeNull()
  })

  it('updates everything, names what stays, and offers nothing more', async () => {
    const friends = await open('updates'), renew = vi.spyOn(friends, 'renewAddons')
    const all = await screen.findByRole('button', { name: 'Обновить всё' })
    expect(all.title).toBe('Fabric API, Lithium')
    await userEvent.click(all)
    expect((await screen.findByText('Пока остались прежними: Lithium')).getAttribute('role')).toBe('status')
    expect((await row('Fabric API')).getByText('1.5.0')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Обновить всё' })).toBeNull())
    expect(renew).toHaveBeenCalledTimes(1)
  })

  it('on a working server says when it happens, and the copy waits for a stop', async () => {
    await open('updates-running')
    await userEvent.click(await screen.findByRole('button', { name: 'Обновить всё' }))
    expect(await screen.findByText('Обновится после перезапуска')).toBeTruthy()
    expect(button('Перезапустить')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Обновить всё' })).toBeNull()
    expect(button(/^Есть копия от .* останови сервер$/).disabled).toBe(true)
  })

  it('goes back to the copy only after a question', async () => {
    const friends = await open('updates'), back = vi.spyOn(friends, 'restoreCopy')
    await userEvent.click(await screen.findByRole('button', { name: /^Вернуть сервер из копии от 28 декабря/ }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отмена' }))
    expect(back).not.toHaveBeenCalled()
    await userEvent.click(button(/^Вернуть сервер из копии/))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Вернуть' }))
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('button', { name: /из копии от 29 декабря/ })).toBeTruthy()
  })

  it('a pin keeps the version', async () => {
    const friends = await open('host'), change = vi.spyOn(friends, 'addonChange')
    await userEvent.click((await row('Lithium')).getByRole('button', { name: 'Не обновлять Lithium' }))
    const pinned = await (await row('Lithium')).findByRole('button', { name: 'Снова обновлять Lithium' })
    expect(pinned.getAttribute('aria-pressed')).toBe('true')
    expect(change.mock.calls[0]![1]).toEqual({ action: 'pin', file: 'Lithium.jar' })
  })
})

it('a mod of the game has a pin too', async () => {
  const { bridge } = createFakeBridge()
  await bridge.mods.change({ kind: 'mod', version: '26.3', id: 'AANobbMI', action: 'install' })
  render(<CatalogScreen bridge={bridge} version="26.3" locked={false} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Установленные' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Не обновлять Sodium' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Снова обновлять Sodium' }))
  expect(await screen.findByRole('button', { name: 'Не обновлять Sodium' })).toBeTruthy()
})
