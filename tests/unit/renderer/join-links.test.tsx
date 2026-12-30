// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalServer } from '@shared/externalServers'
import { publicError } from '@shared/errors'
import type { JoinLink } from '@shared/joinLinks'
import type { GameState } from '@shared/lifecycle'
import { EMPTY_SERVER_LIST_STATE } from '@shared/servers'
import type { SessionSummary } from '@shared/session'
import { createFakeBridge } from '@renderer/dev/fakeBridge'
import { createFakeExternal } from '@renderer/dev/fakeExternal'
import { createFakeFriends } from '@renderer/dev/fakeFriends'
import PlayScreen from '@renderer/screens/PlayScreen'

const HOME = 'https://join.mcworld.egorka.fun'
const WORLD: JoinLink = { kind: 'world', id: 'w1' }
const idle: GameState = { kind: 'idle', install: 'installed' }
const steve: SessionSummary = { nickname: 'Steve', uuid: 'u' }
const write = vi.fn(async (text: string) => void text)

beforeEach(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
})
afterEach(() => {
  cleanup()
  write.mockClear()
})

async function open(tab: 'world' | 'local' | 'external', start: { game?: GameState | undefined; session?: SessionSummary | undefined; link?: JoinLink | null } = { game: idle, session: steve }) {
  const { bridge: base } = createFakeBridge(idle)
  const friends = createFakeFriends('host'), external = createFakeExternal('list')
  const bridge = { ...base, friends: friends.friends, external: external.external }
  const play = vi.spyOn(bridge.join, 'play'), onNeedNickname = vi.fn(), taken = vi.fn()
  const settings = await base.settings.get(), f = await bridge.friends.state(), e = await bridge.external.state()
  if (!settings.ok || !f.ok || !e.ok) throw new Error('no state')
  const local: ExternalServer = { ...e.value.servers[0]!, address: '127.0.0.1:25570', name: 'Свой' }
  // One object per opened link, as in App.
  const boxes = new Map<JoinLink | null, { link: JoinLink | null }>()
  const box = (link: JoinLink | null) => boxes.get(link) ?? boxes.set(link, { link }).get(link)!
  const view = (o: typeof start) => (
    <PlayScreen
      bridge={bridge} game={o.game} gameError={undefined} lastInstall="installed" session={o.session} settings={{ ...settings.value, serversTab: tab }} versions={undefined} versionsError={undefined}
      updateSettings={bridge.settings.update} refreshVersions={vi.fn()} onOpenLogs={vi.fn()} onSettings={vi.fn()} onNeedNickname={onNeedNickname}
      servers={{ ...EMPTY_SERVER_LIST_STATE, source: 'network', servers: [{ id: 'w1', name: 'Мир', address: 'w1.example', port: null, version: '26.3', status: 'online', players: { online: 1, max: 20 } }] }}
      friends={{ ...f.value, servers: f.value.servers.map((s, i) => (i === 2 ? { ...s, code: null } : s)) }} external={{ ...e.value, servers: [...e.value.servers, local] }}
      joinLink={o.link === undefined ? undefined : box(o.link)} onJoinTaken={taken}
    />
  )
  const { rerender } = render(view(start))
  const user = userEvent.setup()
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(write)
  return { user, play, onNeedNickname, taken, show: (next: typeof start) => { rerender(view(next)); return act(() => new Promise((r) => setTimeout(r, 5))) } }
}

describe('«Поделиться»', () => {
  const rows = [
    ['world', 'Мир', `${HOME}/play/world/w1`],
    // An own server is shared by its invitation, the others by the direct link.
    ['local', 'Мобы и друзья', `${HOME}/j/W3KD8NQZ`],
    ['local', 'Сервер RedstoneCat', `${HOME}/j/K7QF2M9X?play=1`],
    ['external', 'Только лицензия', `${HOME}/play/server/vanilla.example:25570`],
  ] as const
  const rowOf = (name: string) => screen.getByText(name, { selector: 'p' }).closest('li')!

  it.each(rows)('%s: %s copies the link and gives it to Telegram with the name', async (tab, name, url) => {
    const { user } = await open(tab)
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const button = within(rowOf(name)).getByRole('button', { name: 'Поделиться' })
    expect(button.title).toBe('Поделиться')
    await user.click(button)
    expect(within(screen.getByRole('menu', { name: `Поделиться: ${name}` })).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Скопировать ссылку', 'Поделиться в Telegram'])
    await user.click(screen.getByRole('menuitem', { name: 'Скопировать ссылку' }))
    expect(write).toHaveBeenCalledExactlyOnceWith(url)
    expect(opened).not.toHaveBeenCalled()
    await user.click(button)
    await user.click(screen.getByRole('menuitem', { name: 'Поделиться в Telegram' }))
    const [address, ...rest] = opened.mock.calls[0]!
    const to = new URL(String(address))
    expect([to.origin + to.pathname, to.searchParams.get('url'), to.searchParams.get('text'), ...rest]).toEqual(['https://t.me/share/url', url, name, '_blank', 'noopener'])
    opened.mockRestore()
  })

  it('works from the keyboard and returns the focus', async () => {
    const { user } = await open('world')
    const button = within(rowOf('Мир')).getByRole('button', { name: 'Поделиться' })
    button.focus()
    await user.keyboard('{Enter}')
    expect(document.activeElement?.textContent).toBe('Скопировать ссылку')
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement?.textContent).toBe('Поделиться в Telegram')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button)
    await user.keyboard('{Enter}{Enter}')
    expect(write).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(button)
  })

  it.each([
    ['an own server without a code', 'local', 'Старый мир'],
    ['a server on this computer', 'external', 'Свой'],
  ] as const)('there is no button for %s', async (_, tab, name) => {
    await open(tab)
    expect(within(rowOf(name)).queryByRole('button', { name: 'Поделиться' })).toBeNull()
  })
})

describe('an opened link', () => {
  it('waits for the player and the first check of a cold start, then plays once and shows the tab of the server', async () => {
    const { play, taken, show } = await open('external', { link: WORLD })
    await show({ link: WORLD, game: { kind: 'checking', thenPlay: false, verify: false }, session: steve })
    expect(play).not.toHaveBeenCalled()
    await show({ link: WORLD, game: idle, session: steve })
    expect(play).toHaveBeenCalledExactlyOnceWith(WORLD)
    expect(taken).toHaveBeenCalledOnce()
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('MC World')
  })

  it('asks for a nickname first', async () => {
    const { play, onNeedNickname, show } = await open('world', { game: idle, session: { nickname: null, uuid: null } })
    await show({ link: WORLD, game: idle, session: { nickname: null, uuid: null } })
    expect(play).not.toHaveBeenCalled()
    await (onNeedNickname.mock.calls[0]![1] as () => Promise<unknown>)()
    expect(play).toHaveBeenCalledExactlyOnceWith(WORLD)
  })

  it('waits until the player signs in again', async () => {
    const account = { id: 'a', nickname: 'Steve', needsLogin: true }
    const { play, show } = await open('world', { link: WORLD, game: idle, session: { ...steve, activeAccountId: 'a', accounts: [account] } as SessionSummary })
    await show({ link: WORLD, game: idle, session: { ...steve, activeAccountId: 'a', accounts: [account] } as SessionSummary })
    expect(play).not.toHaveBeenCalled()
    await show({ link: WORLD, game: idle, session: { ...steve, activeAccountId: 'a', accounts: [{ ...account, needsLogin: false }] } as SessionSummary })
    expect(play).toHaveBeenCalledOnce()
  })

  it('says what is wrong, and «Повторить» tries the same link', async () => {
    const { play, user, show } = await open('world')
    await show({ link: null, game: idle, session: steve })
    expect(screen.getByRole('alert').textContent).toContain('Ссылка на сервер не работает')
    play.mockResolvedValueOnce({ ok: false, error: publicError('FRIENDS_OFFLINE') })
    await show({ link: WORLD, game: idle, session: steve })
    expect(screen.getByRole('alert').textContent).toContain('Нет связи с MC World')
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    await waitFor(() => expect(play).toHaveBeenCalledTimes(2))
    expect(play).toHaveBeenLastCalledWith(WORLD)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })
})
