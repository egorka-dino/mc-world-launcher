import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GameState } from '@shared/lifecycle'
import { EMPTY_SERVER_LIST_STATE } from '@shared/servers'
import type { ServerListState } from '@shared/servers'
import { ServersPanel } from '@renderer/components/ServersPanel'
import { createFakeBridge } from '@renderer/dev/fakeBridge'
import PlayScreen from '@renderer/screens/PlayScreen'

afterEach(cleanup)

const list: ServerListState = {
  servers: [
    { id: 'survival', name: 'MC World: Выживание', address: 'play.mc-world.example', port: null, version: '26.3', status: 'online', players: { online: 3, max: 20 } },
    { id: 'creative', name: 'Креатив', address: 'creative.mc-world.example', port: 25570, version: '1.21.1', status: 'starting', players: null },
    { id: 'mini', name: 'Мини-игры', address: 'mini.mc-world.example', port: null, version: null, status: 'offline', players: null },
  ],
  source: 'network',
  fetchedAt: 1,
  loading: false,
  failed: false,
}

function panel(state: ServerListState | undefined, over: Partial<Parameters<typeof ServersPanel>[0]> = {}) {
  const props = { state, gameVersion: '26.3', versions: ['26.3', '1.21.1'], disabled: false, onRefresh: vi.fn(), onPlay: vi.fn(), onCancelWake: vi.fn(), ...over }
  render(<ServersPanel {...props} />)
  return props
}

describe('ServersPanel', () => {
  it('lists each server with its status, players and a play button that names the server', async () => {
    const user = userEvent.setup()
    const props = panel(list)
    const region = screen.getByRole('region', { name: 'Серверы' })
    const rows = within(region).getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(rows[0]!.textContent).toContain('Работает')
    expect(within(rows[0]!).getByRole('button', { name: '3 из 20 играют' }).textContent).toBe('3/20')
    expect(rows[1]!.textContent).toContain('Просыпается')
    expect(rows[2]!.textContent).toContain('Сервер спит')
    expect(region.textContent).not.toContain('Спящий сервер просыпается, когда ты на него заходишь')
    expect(rows[2]!.textContent).not.toContain('Спящий сервер')
    expect(rows[2]!.textContent).not.toMatch(/игра(ет|ют)|Никого/)
    expect(rows[1]!.textContent).not.toMatch(/игра(ет|ют)|Никого/)
    await user.click(screen.getByRole('button', { name: 'Играть на сервере MC World: Выживание' }))
    expect(props.onPlay).toHaveBeenCalledExactlyOnceWith(list.servers[0])
  })

  it('says how many play on a working server in simple words, and no nicknames yet', () => {
    const at = (online: number) => ({ ...list.servers[0]!, players: { online, max: 20 } })
    panel({ ...list, servers: [at(0), { ...at(1), id: 'b' }, { ...at(2), id: 'c' }, { ...at(21), id: 'd' }, { ...at(11), id: 'e' }] })
    for (const [label, count] of [['Никого нет', '0/20'], ['1 из 20 играет', '1/20'], ['2 из 20 играют', '2/20'],
      ['21 из 20 играет', '21/20'], ['11 из 20 играют', '11/20']] as const) {
      expect(screen.getByRole('button', { name: label }).textContent).toBe(count)
    }
    expect(screen.queryByRole('list', { name: 'Кто играет' })).toBeNull()
  })

  it('offers to join a sleeping server and shows the autostart hint after falling back', () => {
    panel(list)
    for (const name of ['Мини-игры', 'Креатив']) {
      const button = screen.getByRole<HTMLButtonElement>('button', { name: `Играть на сервере ${name}` })
      expect(button.disabled).toBe(false)
      expect(button.getAttribute('aria-describedby')).toBeNull()
    }
    expect(screen.getByRole('button', { name: 'Играть на сервере MC World: Выживание' }).getAttribute('aria-describedby')).toBeNull()
    cleanup()
    panel({ ...list, join: { kind: 'fallback', id: 'mini' } })
    const button = screen.getByRole('button', { name: 'Играть на сервере Мини-игры' })
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toContain('около минуты')
    cleanup()
    panel(list, { disabled: true })
    for (const b of screen.getAllByRole<HTMLButtonElement>('button', { name: /^Играть на сервере/ })) expect(b.disabled).toBe(true)
  })

  it('shows a timer and Cancel in the waking row and locks other server joins', async () => {
    const user = userEvent.setup()
    const onCancelWake = vi.fn()
    panel({ ...list, join: { kind: 'waking', id: 'mini', startedAt: Date.now() - 13_000 } }, { onCancelWake })
    const row = screen.getAllByRole('listitem')[2]!
    expect(within(row).getByRole('status').textContent).toBe('Сервер просыпается…')
    expect(within(row).getByText('0:13')).toBeTruthy()
    for (const button of screen.getAllByRole<HTMLButtonElement>('button', { name: /^Играть на сервере/ })) {
      expect(button.disabled).toBe(true)
    }
    await user.click(within(row).getByRole('button', { name: 'Отмена' }))
    expect(onCancelWake).toHaveBeenCalledOnce()
  })

  it('shows a timeout beside the server and lets children try again', () => {
    panel({ ...list, join: { kind: 'timeout', id: 'mini' } })
    const row = screen.getAllByRole('listitem')[2]!
    expect(within(row).getByRole('alert').textContent).toBe('Не получилось разбудить сервер, попробуй ещё раз')
    expect(within(row).getByRole<HTMLButtonElement>('button', { name: 'Играть на сервере Мини-игры' }).disabled).toBe(false)
  })

  it('no version warning or switch link when the server runs another installable version: Play starts it', async () => {
    const user = userEvent.setup()
    const props = panel(list)
    expect(screen.queryByText(/Сервер на версии|Версию сервера/)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Выбрать/ })).toBeNull()
    expect(screen.getAllByRole('listitem')[1]!.textContent).toContain('1.21.1')
    await user.click(screen.getByRole('button', { name: 'Играть на сервере Креатив' }))
    expect(props.onPlay).toHaveBeenCalledExactlyOnceWith(list.servers[1])
  })

  it('warns only about a server version the launcher cannot install, read out of texts like "1.21.1 (Paper 133)"', () => {
    panel({ ...list, servers: [{ ...list.servers[0]!, version: '1.21.1 (Paper 133)' }] }, { versions: ['26.3'] })
    expect(screen.getByText('Версию сервера 1.21.1 не скачать, запустится 26.3.')).toBeTruthy()
    cleanup()
    const servers = list.servers.map((s, i) => ({ ...s, version: ['26.3 (0.20.1)', '26.3 (273)', 'Paper'][i]! }))
    panel({ ...list, servers }, { versions: ['26.3'] })
    expect(screen.queryByText(/Версию сервера/)).toBeNull()
  })

  it('no warning while the version list is still loading', () => {
    panel(list, { versions: undefined })
    expect(screen.queryByText(/Версию сервера/)).toBeNull()
  })

  it('loading, failed without a saved list (with retry), saved list after a failure, empty list', async () => {
    const user = userEvent.setup()
    panel({ ...EMPTY_SERVER_LIST_STATE, loading: true })
    expect(screen.getByText('Загружаем серверы…')).toBeTruthy()
    cleanup()
    const failed = panel({ ...EMPTY_SERVER_LIST_STATE, failed: true })
    expect(screen.getByText('Не получилось загрузить серверы. Проверь интернет.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(failed.onRefresh).toHaveBeenCalledTimes(1)
    cleanup()
    panel({ ...list, source: 'cache', failed: true })
    expect(screen.getByText('Нет связи с сайтом. Показываем сохранённый список.')).toBeTruthy()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    cleanup()
    panel({ ...list, servers: [] })
    expect(screen.getByText('Сейчас серверов нет. Загляни позже!')).toBeTruthy()
  })

  it('the refresh button calls refresh and is disabled while loading', async () => {
    const user = userEvent.setup()
    const props = panel(list)
    await user.click(screen.getByRole('button', { name: 'Обновить список серверов' }))
    expect(props.onRefresh).toHaveBeenCalledTimes(1)
    cleanup()
    panel({ ...list, loading: true })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Обновить список серверов' }).disabled).toBe(true)
  })
})

describe('PlayScreen with servers', () => {
  function screenWith(game: GameState, over: Record<string, unknown> = {}) {
    const { bridge } = createFakeBridge(game.kind === 'idle' ? game : { kind: 'idle', install: 'installed' })
    const playServer = vi.spyOn(bridge.game, 'playServer')
    const onNeedNickname = vi.fn()
    render(
      <PlayScreen
        bridge={bridge} game={game} gameError={undefined} lastInstall="installed"
        session={{ nickname: 'Steve', uuid: 'u' }} settings={undefined} versions={undefined} versionsError={undefined}
        updateSettings={bridge.settings.update} refreshVersions={vi.fn()}
        onOpenLogs={vi.fn()} onSettings={vi.fn()} onNeedNickname={onNeedNickname} servers={list} refreshServers={vi.fn()} {...over}
      />,
    )
    return { playServer, onNeedNickname }
  }

  it('"Играть на сервере" starts the game into that server', async () => {
    const user = userEvent.setup()
    const { playServer } = screenWith({ kind: 'idle', install: 'installed' })
    await user.click(screen.getByRole('button', { name: 'Играть на сервере Креатив' }))
    expect(playServer).toHaveBeenCalledExactlyOnceWith('creative')
  })

  it('without a nickname it asks for one and remembers the server', async () => {
    const user = userEvent.setup()
    const { playServer, onNeedNickname } = screenWith({ kind: 'idle', install: 'installed' }, { session: { nickname: '', uuid: null } })
    await user.click(screen.getByRole('button', { name: 'Играть на сервере Креатив' }))
    expect(playServer).not.toHaveBeenCalled()
    expect(onNeedNickname).toHaveBeenCalledExactlyOnceWith('', expect.any(Function))
    await (onNeedNickname.mock.calls[0]![1] as () => Promise<unknown>)()
    expect(playServer).toHaveBeenCalledExactlyOnceWith('creative')
  })

  it('server joins are disabled while the game runs', () => {
    screenWith({ kind: 'running', pid: 1, startedAt: Date.now() })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Играть на сервере Креатив' }).disabled).toBe(true)
  })
})

it('shows unavailable names offline without making a request and returns focus on close', async () => {
  panel(list)
  const user = userEvent.setup()
  const count = screen.getByRole('button', { name: '3 из 20 играют' })
  count.focus()
  await user.keyboard('{Enter}')
  const popover = screen.getByRole('dialog', { name: 'Кто играет' })
  expect(within(popover).getByText('Имена игроков доступны в профиле MC World.')).toBeTruthy()
  await user.keyboard('{Escape}')
  expect(document.activeElement).toBe(count)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('distinguishes loading names, a failed read with retry, and an empty answer', async () => {
  const user = userEvent.setup()
  const common = {
    state: list, gameVersion: '26.3', versions: ['26.3'], disabled: false, namesEnabled: true,
    onRefresh: vi.fn(), onPlay: vi.fn(), onCancelWake: vi.fn(), onRefreshNames: vi.fn(),
  }
  const view = render(<ServersPanel {...common} />)
  await user.click(screen.getByRole('button', { name: '3 из 20 играют' }))
  expect(screen.getByRole('status').textContent).toBe('Загружаем список игроков…')
  view.rerender(<ServersPanel {...common} playerNames={{}} />)
  expect(screen.getByRole('alert').textContent).toBe('Не удалось загрузить список игроков.')
  await user.click(screen.getByRole('button', { name: 'Повторить' }))
  expect(common.onRefreshNames).toHaveBeenCalledOnce()
  view.rerender(<ServersPanel {...common} playerNames={{ survival: [] }} />)
  expect(screen.getByText('Никого нет')).toBeTruthy()
})
