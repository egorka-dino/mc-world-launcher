// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publicError } from '../../../src/shared/errors'
import type { MissingModsState } from '../../../src/shared/friendMods'
import type { FriendsState } from '../../../src/shared/friends'
import type { LauncherBridge } from '../../../src/shared/ipc'
import { MissingModsBanner, UnknownModsDialog } from '../../../src/renderer/components/ServerMods'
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

async function open(scenario: string) {
  const { friends } = createFakeFriends(scenario), ok = async () => ({ ok: true as const, value: undefined })
  const play = vi.fn<LauncherBridge['friends']['play']>(ok), disconnect = vi.fn(ok), openGameDir = vi.fn(ok), result = await friends.state()
  if (!result.ok) throw new Error('no state')
  const bridge = { friends: { ...friends, play, disconnect }, shell: { openGameDir } } as unknown as LauncherBridge
  const friend = result.value.friends.find((f) => f.mods)!
  // The dialog belongs to the window: Play is on more than one screen.
  render(<>
    <FriendsScreen bridge={bridge} friends={result.value satisfies FriendsState} gameLocked={false} onNeedNickname={() => undefined} />
    <UnknownModsDialog bridge={bridge} friend={friend} onPlay={(without) => void play(friend.code, without)} />
  </>)
  return { friend, play, disconnect, openGameDir, row: within(screen.getByText(friend.name).closest<HTMLElement>('.server-row')!) }
}

it('shows how the download goes and lets the player call it off', async () => {
  const s = await open('mods')
  expect(s.row.getByRole('progressbar', { name: 'Скачиваем моды сервера' })).toBeDefined()
  await userEvent.click(s.row.getByRole('button', { name: 'Отменить' }))
  expect(s.disconnect).toHaveBeenCalledWith(s.friend.code)
})

it('tells about a failure and tries again', async () => {
  const s = await open('mods-failed')
  expect(s.row.getByText(/Не получилось скачать моды сервера/)).toBeDefined()
  await userEvent.click(s.row.getByRole('button', { name: 'Повторить' }))
  expect(s.play).toHaveBeenCalledWith(s.friend.code)
})

it('names the mods Modrinth does not know and leaves the choice to the player', async () => {
  const s = await open('mods-unknown'), dialog = within(screen.getByRole('dialog', { name: 'Этих модов нет на Modrinth' }))
  expect(dialog.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Castle Blocks', 'Наши мобы'])
  await userEvent.click(dialog.getByRole('button', { name: 'Открыть папку' }))
  expect(s.openGameDir).toHaveBeenCalled()
  await userEvent.click(dialog.getByRole('button', { name: 'Отмена' }))
  expect([s.disconnect.mock.calls, s.play.mock.calls]).toEqual([[[s.friend.code]], []])
  await userEvent.click(dialog.getByRole('button', { name: 'Играть без них' }))
  expect(s.play).toHaveBeenCalledWith(s.friend.code, ['castle_blocks', 'our-mobs'])
})

it('says in a tooltip which mods of the player step aside', async () => {
  const s = await open('mods-replaced')
  expect(s.row.getByTitle('Только на этом сервере твои моды заменены: Fabric API')).toBeDefined()
})

it('offers to install only what is found for sure', async () => {
  const install = vi.fn(async () => ({ ok: true as const, value: undefined })), bridge = { missingMods: { install, dismiss: install } } as unknown as LauncherBridge
  const view = (missing: MissingModsState) => <MissingModsBanner bridge={bridge} missing={missing} />
  const known = [{ id: 'xaerominimap', title: "Xaero's Minimap" }], unknown = [{ id: 'castle', title: null }]
  const { rerender } = render(view({ mods: unknown, status: 'ready' }))
  expect(screen.queryByRole('button', { name: 'Установить' })).toBeNull()
  expect(screen.getByText('Не нашли на Modrinth: castle. Спроси у хозяина сервера.')).toBeDefined()
  rerender(view({ mods: known, status: 'ready' }))
  await userEvent.click(screen.getByRole('button', { name: 'Установить' }))
  expect(install).toHaveBeenCalledTimes(1)
  rerender(view({ mods: known, status: 'installing', progress: 0.5 }))
  expect(screen.getByRole('progressbar')).toBeDefined()
  rerender(view({ mods: known, status: 'ready', error: publicError('SERVER_MODS_FAILED') }))
  expect(screen.getByRole('button', { name: 'Повторить' })).toBeDefined()
  rerender(view({ mods: known, status: 'installed' }))
  expect(screen.getByText('Готово. Закрой игру и зайди на этот сервер из лаунчера.')).toBeDefined()
})
