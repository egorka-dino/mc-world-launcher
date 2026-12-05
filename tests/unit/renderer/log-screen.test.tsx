import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { IpcResult } from '@shared/ipc'
import { MAX_LOG_LINES } from '@shared/ipc'
import { LogScreen } from '@renderer/screens/LogScreen'
import { Toaster } from 'sonner'
import { createFakeBridge } from '@renderer/dev/fakeBridge'

afterEach(cleanup)

function show() {
  const { bridge } = createFakeBridge()
  const unsubscribe = vi.fn()
  let emit: ((lines: string[]) => void) | undefined
  const onLog = vi.spyOn(bridge.on, 'gameLog').mockImplementation((callback) => {
    emit = callback
    return unsubscribe
  })
  let load: ((value: IpcResult<string[]>) => void) | undefined
  const gate = new Promise<IpcResult<string[]>>((resolve) => {
    load = resolve
  })
  const recent = vi
    .spyOn(bridge.diag, 'recentLog')
    .mockReturnValueOnce(gate)
    .mockResolvedValue({ ok: true, value: ['launcher line'] })
  const view = render(<><LogScreen bridge={bridge} initialSource="game" onDismiss={vi.fn()} /><Toaster /></>)
  return {
    view,
    unsubscribe,
    recent,
    onLog,
    load: (lines: string[]) => load?.({ ok: true, value: lines }),
    emit: (lines: string[]) => emit?.(lines),
  }
}

it('joins history and live batches in order, and bounds the result to 2000 lines', async () => {
  const { view, unsubscribe, load, emit } = show()
  act(() => emit(['overlap', 'live 1']))
  await act(async () => load(['history', 'overlap']))
  await act(async () => emit(['live 2']))
  const log = view.container.querySelector('pre')
  expect(log?.textContent?.trim().split('\n')).toEqual(['history', 'overlap', 'live 1', 'live 2'])
  act(() => emit(Array.from({ length: MAX_LOG_LINES }, (_, index) => `line ${index}`)))
  expect(log?.querySelectorAll('span')).toHaveLength(MAX_LOG_LINES)
  expect(log?.textContent).not.toContain('history')
  expect(log?.querySelector('span:last-child')?.textContent?.trim()).toBe('line 1999')
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('keeps the scroll position while reading and jumps down on demand', async () => {
  const { load, emit } = show()
  await act(async () => load(['first']))
  const area = within(screen.getByRole('tabpanel', { name: 'Игра' })).getByLabelText('Игра')
  Object.defineProperties(area, { scrollHeight: { value: 500 }, clientHeight: { value: 100 } })
  area.scrollTop = 100
  fireEvent.scroll(area)
  act(() => emit(['second']))
  expect(area.scrollTop).toBe(100)
  await userEvent.click(screen.getByRole('button', { name: 'Вниз' }))
  expect(area.scrollTop).toBe(500)
  expect(screen.queryByRole('button', { name: 'Вниз' })).toBeNull()
})

it('resumes following when the reader scrolls to the end and respects an explicit pause', async () => {
  const { load, emit } = show()
  await act(async () => load(['first']))
  const area = within(screen.getByRole('tabpanel', { name: 'Игра' })).getByLabelText('Игра')
  const follow = screen.getByRole('button', { name: 'Следить за обновлениями журнала' })
  Object.defineProperties(area, { scrollHeight: { value: 500 }, clientHeight: { value: 100 } })
  area.scrollTop = 100
  fireEvent.scroll(area)
  expect(follow.getAttribute('aria-pressed')).toBe('false')
  area.scrollTop = 400
  fireEvent.scroll(area)
  expect(follow.getAttribute('aria-pressed')).toBe('true')
  act(() => emit(['second']))
  expect(area.scrollTop).toBe(500)

  await userEvent.click(follow)
  area.scrollTop = 400
  fireEvent.scroll(area)
  act(() => emit(['third']))
  expect(follow.getAttribute('aria-pressed')).toBe('false')
  expect(area.scrollTop).toBe(400)
})

it('loads the launcher tab without mixing in game log entries', async () => {
  const { unsubscribe, recent, load } = show()
  await act(async () => load([]))
  expect(screen.getByText('Здесь появятся сообщения игры после запуска.')).toBeTruthy()
  await userEvent.click(screen.getByRole('tab', { name: 'Лаунчер' }))
  await waitFor(() => expect(screen.getByText('launcher line')).toBeTruthy())
  expect(recent).toHaveBeenLastCalledWith({ lines: MAX_LOG_LINES, source: 'launcher' })
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('confirms that diagnostics were copied with the journal open', async () => {
  const { load } = show()
  await act(async () => load([]))
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Скопировать диагностику' }))
  expect(await screen.findByText('Скопировано')).toBeTruthy()
})

it('matches search and level together and shows a useful empty result', async () => {
  const { load } = show()
  await act(async () => load(['[INFO] Keepalive', '[WARN] Keepalive delayed', '[ERROR] Other issue',
    '{"t":"2026-12-05T00:00:00.000Z","level":"warn","msg":"Keepalive failed"}']))
  const user = userEvent.setup()
  await user.selectOptions(screen.getByRole('combobox', { name: 'Уровень сообщений' }), 'warn')
  expect(screen.getByText('[WARN] Keepalive delayed')).toBeTruthy()
  expect(screen.queryByText('[INFO] Keepalive')).toBeNull()
  expect(screen.getByText(/Keepalive failed/)).toBeTruthy()
  await user.type(screen.getByRole('searchbox'), 'unmatched')
  expect(screen.getByText('По этому запросу ничего не найдено.')).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Скопировать видимые строки' }).disabled).toBe(true)
})
