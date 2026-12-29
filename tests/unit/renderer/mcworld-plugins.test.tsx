// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LauncherBridge } from '../../../src/shared/ipc'
import type { McWorldPlugin } from '../../../src/shared/plugins'
import type { SessionSummary } from '../../../src/shared/session'
import { createFakeBridge } from '../../../src/renderer/dev/fakeBridge'
import { createFakeFriends } from '../../../src/renderer/dev/fakeFriends'
import { samplePlugins } from '../../../src/renderer/dev/fakePlugins'
import { CatalogScreen } from '../../../src/renderer/screens/CatalogScreen'
import { FriendsScreen } from '../../../src/renderer/screens/FriendsScreen'

afterEach(cleanup)
const SPARK = samplePlugins[0]!, OLD: McWorldPlugin = { ...SPARK, versions: SPARK.versions.slice(1) }
const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>('button', { name })

function bridgeWith(plugins: McWorldPlugin[] | null) {
  const { bridge } = createFakeBridge()
  let session: ((s: SessionSummary) => void) | undefined
  const answer = { plugins }
  const list = vi.fn(async () => ({ ok: true as const, value: answer.plugins }))
  const full: LauncherBridge = { ...bridge, plugins: { list }, on: { ...bridge.on, sessionChanged: (cb) => { session = cb; return () => { session = undefined } } } }
  return { bridge: full, list, answer, changeAccount: (next: McWorldPlugin[] | null) => act(async () => { answer.plugins = next; session?.({ nickname: null } as SessionSummary) }) }
}

describe('the MC World catalog in the game', () => {
  const open = (plugins: McWorldPlugin[] | null) => {
    const all = bridgeWith(plugins)
    render(<CatalogScreen bridge={all.bridge} version="26.3" locked={false} />)
    return all
  }

  it('is not there without the feature, not even a word about it', async () => {
    const { list } = open(null)
    await button('Установить Sodium')
    expect(list).toHaveBeenCalledWith('mod', '26.3')
    expect(screen.queryByText(/MC World/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'MC World' })).toBeNull()
  })

  it('shows a card, its page, installs, and offers the settings', async () => {
    const { bridge } = open(samplePlugins), change = vi.spyOn(bridge.mods, 'change'), details = vi.spyOn(bridge.mods, 'details')
    await userEvent.click(await button('MC World'))
    const row = within((await screen.findByText('Огонёк', { selector: 'strong' })).closest('li')!)
    expect(row.getByText('Пробная версия')).toBeTruthy()
    // In the game it is this very mod that gives the voice.
    expect(row.queryByText('Для голоса нужен и друзьям')).toBeNull()
    await userEvent.click(await button('Подробнее о Огонёк'))
    expect(await row.findByText('Ключ, который взрослый получает сам')).toBeTruthy()
    expect(row.getByRole('img', { name: 'Огонёк в лесу' })).toBeTruthy()
    expect([row.getByText('0.1.0'), row.getByText('Научился светить.'), row.getByText('Лицензия MIT')]).toHaveLength(3)
    expect(row.getByRole('link', { name: 'Открыть код на GitHub' }).getAttribute('href')).toBe('https://github.com/egorka-dino/spark-friend')
    expect(details).not.toHaveBeenCalled()
    await userEvent.click(await button('Установить Огонёк'))
    expect(change).toHaveBeenCalledWith({ kind: 'mod', version: '26.3', id: 'mcw:spark-friend', action: 'install' })
    expect(await screen.findByText('Огонёк установлен')).toBeTruthy()
    await userEvent.click(await button('Установленные'))
    expect(await button('Настройки Огонёк')).toBeTruthy()
  })

  it('offers a newer version, and keeps the installed one when the catalog goes away', async () => {
    const m = bridgeWith([OLD]), change = vi.spyOn(m.bridge.mods, 'change')
    vi.spyOn(m.bridge.mods, 'list').mockResolvedValue({ ok: true, value: { supported: true, shaders: [], resourcepacks: [], items: [{ id: SPARK.id, title: SPARK.name, description: '', icon: null, downloads: 0, version: '0.1.0', enabled: true }] } })
    render(<CatalogScreen bridge={m.bridge} version="26.3" locked={false} />)
    await userEvent.click(await button('MC World'))
    expect(await screen.findByText('Огонёк установлен')).toBeTruthy()
    await m.changeAccount(samplePlugins)
    await button('Обновить Огонёк до 0.2.0')
    await userEvent.click(await button('Установленные'))
    await userEvent.click(await button('Обновить Огонёк до 0.2.0'))
    expect(change).toHaveBeenCalledWith({ kind: 'mod', version: '26.3', id: SPARK.id, action: 'install' })
    await m.changeAccount(null)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'MC World' })).toBeNull())
    expect([await button('Выключить Огонёк'), await button('Удалить Огонёк')]).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /Обновить Огонёк|Подробнее/ })).toBeNull()
  })

  it('closes an open catalog when another account signs in', async () => {
    const m = open(samplePlugins)
    await userEvent.click(await button('MC World'))
    await screen.findByText('Огонёк')
    await m.changeAccount(null)
    await waitFor(() => expect(screen.queryByText('Огонёк')).toBeNull())
    expect(await button('Установить Sodium')).toBeTruthy()
  })
})

describe('the MC World catalog on an own server', () => {
  it('says that the voice needs the mod of friends too, installs and updates', async () => {
    const { friends, subscribe } = createFakeFriends('host'), m = bridgeWith(samplePlugins), change = vi.spyOn(friends, 'addonChange')
    const first = await friends.state()
    if (!first.ok) throw new Error('no state')
    const view = (state: typeof first.value) => <FriendsScreen bridge={{ ...m.bridge, friends }} friends={state} gameLocked={false} onNeedNickname={() => undefined} />
    const { rerender } = render(view(first.value)), off = subscribe((next) => rerender(view(next)))
    await userEvent.click(await button('Моды · 3'))
    await userEvent.click(await button('MC World'))
    expect(m.list).toHaveBeenCalledWith('server-mod', first.value.servers.find((s) => s.config.type === 'fabric')!.config.version)
    expect(await screen.findByText('Для голоса нужен и друзьям')).toBeTruthy()
    await userEvent.click(await button('Установить Огонёк'))
    expect(await screen.findByText('Огонёк установлен')).toBeTruthy()
    await m.changeAccount([{ ...SPARK, versions: [{ ...SPARK.versions[0]!, version: '0.3.0' }] }])
    await userEvent.click(await button('Установленные'))
    await userEvent.click(await button('Обновить Огонёк до 0.3.0'))
    await waitFor(() => expect(change.mock.calls.map(([, request]) => request)).toEqual([{ action: 'install', project: 'mcw:spark-friend' }, { action: 'install', project: 'mcw:spark-friend' }]))
    // The catalog goes away, the plugin stays with its switch.
    await m.changeAccount(null)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'MC World' })).toBeNull())
    expect(await screen.findByRole('switch', { name: 'Включить Огонёк' })).toBeTruthy()
    off()
  })
})
