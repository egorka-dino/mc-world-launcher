import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { publicError } from '@shared/errors'
import type { GameState } from '@shared/lifecycle'
import { PlayBar } from '@renderer/components/PlayBar'
import { createFakeBridge } from '@renderer/dev/fakeBridge'
import PlayScreen from '@renderer/screens/PlayScreen'

afterEach(cleanup)

const states = [
  [undefined, 'Играть', true, 'primary'],
  [{ kind: 'checking', thenPlay: false, verify: false }, 'Играть', true, 'primary'],
  [{ kind: 'idle', install: 'missing' }, 'Установить и играть', false, 'primary'],
  [{ kind: 'idle', install: 'partial' }, 'Доустановить и играть', false, 'primary'],
  [{ kind: 'idle', install: 'installed' }, 'Играть', false, 'primary'],
  [
    {
      kind: 'installing',
      step: 'game',
      phase: 'assets',
      doneBytes: 47,
      totalBytes: 100,
      doneFiles: 57,
      totalFiles: 100,
      thenPlay: true,
    },
    'Отменить',
    false,
    'default',
  ],
  [{ kind: 'launching' }, 'Запускаем…', true, 'primary'],
  [{ kind: 'running', pid: 1, startedAt: Date.now() }, 'Остановить игру', false, 'danger'],
  [{ kind: 'stopping' }, 'Остановить игру', true, 'danger'],
  [{ kind: 'error', retry: 'install', error: publicError('NETWORK_OFFLINE') }, 'Повторить', false, 'primary'],
  [{ kind: 'error', retry: 'play', error: publicError('NETWORK_OFFLINE') }, 'Повторить', false, 'primary'],
  [
    { kind: 'error', retry: 'play', error: publicError('GAME_CRASHED', { code: 1 }) },
    'Играть',
    false,
    'primary',
  ],
] satisfies [GameState | undefined, string, boolean, string][]

const callbacks = { onPrimary: vi.fn(), onDraft: vi.fn(), onBlur: vi.fn(), onVersion: vi.fn() }

it.each(states)('renders the action for %j', (game, label, disabled, variant) => {
  render(
    <PlayBar
      game={game}
      install={game?.kind === 'idle' ? game.install : 'unknown'}
      items={[]}
      selected="1.21.1"
      draft="Steve"
      invalid={false}
      pending={false}
      {...callbacks}
    />,
  )
  const button = screen.getByRole<HTMLButtonElement>('button', { name: label })
  expect(button.disabled).toBe(disabled)
  expect(button.classList.contains('ui-button')).toBe(true)
  if (variant !== 'default') expect(button.classList.contains(`ui-button-${variant}`)).toBe(true)
})

it('announces progress at 25 percent steps and keeps the full progress value available', () => {
  render(
    <PlayBar
      game={{
        kind: 'installing',
        thenPlay: false,
        step: 'game',
        phase: 'libraries',
        doneBytes: 47,
        totalBytes: 100,
        doneFiles: 7,
        totalFiles: 10,
      }}
      install="unknown"
      items={[]}
      selected="1.21.1"
      draft="Steve"
      invalid={false}
      pending={false}
      {...callbacks}
    />,
  )
  expect(screen.getByText('Скачиваем игру, 25 процентов')).toBeTruthy()
  expect(screen.getByRole<HTMLProgressElement>('progressbar').value).toBe(47)
})

it('preserves invalid nickname text and opens the dialog on one Enter press', async () => {
  const user = userEvent.setup()
  const { bridge } = createFakeBridge()
  const onNeedNickname = vi.fn()
  const saveNickname = vi.spyOn(bridge.session, 'setNickname')
  const primary = vi.spyOn(bridge.game, 'primary')
  render(
    <PlayScreen
      bridge={bridge}
      game={{ kind: 'idle', install: 'installed' }}
      gameError={undefined}
      lastInstall="installed"
      session={{ nickname: 'Steve', uuid: 'local' }}
      settings={undefined}
      versions={undefined}
      versionsError={undefined}
      updateSettings={bridge.settings.update}
      saveNickname={bridge.session.setNickname}
      refreshVersions={vi.fn()}
      onOpenLogs={vi.fn()}
      onSettings={vi.fn()}
      onNeedNickname={onNeedNickname}
    />,
  )
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Имя игрока' })
  await user.clear(input)
  await user.type(input, 'ab')
  await user.tab()
  expect(input.value).toBe('ab')
  expect(screen.getByText('Нужно 3–16 символов: A–Z, 0–9, _')).toBeTruthy()
  screen.getByRole('button', { name: 'Играть' }).focus()
  await user.keyboard('{Enter}')
  expect(onNeedNickname).toHaveBeenCalledExactlyOnceWith('ab')
  expect(saveNickname).not.toHaveBeenCalled()
  expect(primary).not.toHaveBeenCalled()
})

function playScreen(over: Record<string, unknown>) {
  const { bridge } = createFakeBridge()
  return render(
    <PlayScreen
      bridge={bridge} game={{ kind: 'idle', install: 'installed' }} gameError={undefined} lastInstall="installed"
      session={{ nickname: '', uuid: null }} settings={undefined} versions={undefined} versionsError={undefined}
      updateSettings={bridge.settings.update} saveNickname={bridge.session.setNickname} refreshVersions={vi.fn()}
      onOpenLogs={vi.fn()} onSettings={vi.fn()} onNeedNickname={vi.fn()} {...over}
    />,
  )
}

it('an empty nickname shows no hint under the field (the line stays reserved)', () => {
  playScreen({})
  expect(screen.queryByText(/От 3 до 16 символов/)).toBeNull()
  expect(screen.queryByText('Без входа в аккаунт')).toBeNull()
  expect(document.querySelector('[id$="-hint"]')?.className).toContain('h-[18px]')
})

it('keeps the signed-in nickname read-only and lets the player choose and recheck it on the site', async () => {
  const { bridge } = createFakeBridge()
  const openProfile = vi.spyOn(bridge.session, 'openProfile')
  const recheck = vi.spyOn(bridge.session, 'recheck')
  const onNeedNickname = vi.fn()
  const active = { id: 'alex', displayName: 'Алекс', nickname: null, avatarUrl: null, needsLogin: false }
  playScreen({
    bridge, onNeedNickname, session: { nickname: null, uuid: null, activeAccountId: active.id, accounts: [active] },
  })
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Имя игрока' }).readOnly).toBe(true)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Играть' }).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Выбрать ник на сайте' }))
  await userEvent.click(screen.getByRole('button', { name: 'Проверить ник' }))
  expect(openProfile).toHaveBeenCalledOnce()
  expect(recheck).toHaveBeenCalledOnce()
  expect(onNeedNickname).not.toHaveBeenCalled()
})

it('an invalid name shows a one-line error in the same reserved line', async () => {
  playScreen({})
  const input = screen.getByRole('textbox')
  await userEvent.type(input, 'a')
  await userEvent.tab()
  expect(screen.getByText('Нужно 3–16 символов: A–Z, 0–9, _')).toBeTruthy()
  const line = document.querySelector('[id$="-hint"]')!
  expect(line.className).toContain('h-[18px]')
  expect(line.className).toContain('whitespace-nowrap')
})

it('a saved nickname shows the offline line', () => {
  playScreen({ session: { nickname: 'Steve', uuid: 'u' } })
  expect(screen.getByText('Без входа в аккаунт')).toBeTruthy()
})

it('the missing-version-list banner has no close button (closing it would only hide why Play is unavailable)', () => {
  playScreen({ session: { nickname: 'Steve', uuid: 'u' }, versionsError: 'MANIFEST_UNAVAILABLE' })
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Закрыть' })).toBeNull()
})

it('a lifecycle error banner can still be closed', () => {
  playScreen({ session: { nickname: 'Steve', uuid: 'u' }, game: { kind: 'error', retry: 'play', error: publicError('GAME_CRASHED', { code: 1 }) } })
  expect(screen.getByRole('button', { name: 'Закрыть' })).toBeTruthy()
})
