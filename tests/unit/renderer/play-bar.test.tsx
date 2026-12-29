import { cleanup, render, screen, within } from '@testing-library/react'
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

const callbacks = { onPrimary: vi.fn(), onVersion: vi.fn() }

it.each(states)('renders the action for %j', (game, label, disabled, variant) => {
  render(
    <PlayBar
      game={game}
      install={game?.kind === 'idle' ? game.install : 'unknown'}
      items={[]}
      selected="1.21.1"
      profile={null}
      noVersions={false}
      waking={false}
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
      profile={null}
      noVersions={false}
      waking={false}
      pending={false}
      {...callbacks}
    />,
  )
  expect(screen.getByText('Скачиваем игру, 25 процентов')).toBeTruthy()
  const progress = screen.getByRole<HTMLProgressElement>('progressbar')
  expect(progress.value).toBe(47)
  expect(progress.closest('footer')?.classList.contains('play-bar-installing')).toBe(true)
  expect(screen.getByTitle('Скачиваем игру · библиотеки').classList.contains('truncate')).toBe(true)
  expect(screen.getByTitle(/МБ · 7 из 10 файлов/).classList.contains('truncate')).toBe(true)
})

function playScreen(over: Record<string, unknown>) {
  const { bridge } = createFakeBridge()
  return render(
    <PlayScreen
      bridge={bridge} game={{ kind: 'idle', install: 'installed' }} gameError={undefined} lastInstall="installed"
      session={{ nickname: '', uuid: null }} settings={undefined} versions={undefined} versionsError={undefined}
      updateSettings={bridge.settings.update} refreshVersions={vi.fn()}
      onOpenLogs={vi.fn()} onSettings={vi.fn()} onNeedNickname={vi.fn()} {...over}
    />,
  )
}

it('opens nickname entry on a single Enter press when there is no profile', async () => {
  const onNeedNickname = vi.fn()
  playScreen({ onNeedNickname })
  screen.getByRole('button', { name: 'Играть' }).focus()
  await userEvent.keyboard('{Enter}')
  expect(onNeedNickname).toHaveBeenCalledExactlyOnceWith('')
})

it('offers nickname entry and MC World sign-in on a fresh install and restores focus on Escape', async () => {
  const onEditNickname = vi.fn()
  playScreen({ onEditNickname, session: { nickname: null, uuid: null, accounts: [] } })
  const trigger = screen.getByRole('button', { name: /Кто играет: Ввести ник/ })
  trigger.focus()
  await userEvent.keyboard('{Enter}')
  expect(screen.getByRole('dialog', { name: 'Кто играет' })).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Войти через MC World' }).disabled).toBe(false)
  await userEvent.keyboard('{Escape}')
  expect(document.activeElement).toBe(trigger)
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(trigger)
  await userEvent.click(screen.getByRole('button', { name: 'Ввести ник' }))
  expect(onEditNickname).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(trigger)
})

it('explains why Play is unavailable for an account without a nickname and offers the fixes next to it', async () => {
  const { bridge } = createFakeBridge()
  const openProfile = vi.spyOn(bridge.session, 'openProfile')
  const recheck = vi.spyOn(bridge.session, 'recheck')
  const active = { id: 'alex', displayName: 'Алекс', nickname: null, avatarUrl: null, needsLogin: false }
  playScreen({ bridge, session: { nickname: null, uuid: null, activeAccountId: active.id, accounts: [active] } })
  const play = screen.getByRole<HTMLButtonElement>('button', { name: 'Играть' })
  expect(play.disabled).toBe(true)
  expect(play.title).toBe('Играть. Сначала выбери ник на сайте MC World.')
  const notice = screen.getByRole('region', { name: 'Сначала выбери ник на сайте MC World.' })
  await userEvent.click(within(notice).getByRole('button', { name: 'Выбрать ник на сайте' }))
  await userEvent.click(within(notice).getByRole('button', { name: 'Проверить ник' }))
  expect(openProfile).toHaveBeenCalledOnce()
  expect(recheck).toHaveBeenCalledOnce()

  await userEvent.click(screen.getByRole('button', { name: /Кто играет/ }))
  const menu = within(screen.getByRole('dialog', { name: 'Кто играет' }))
  expect(menu.queryByRole('button', { name: 'Войти через MC World' })).toBeNull()
  expect(menu.getByRole('button', { name: /Алекс\s*нет ника/ })).toBeTruthy()
  expect(menu.getByRole('button', { name: 'Выбрать ник на сайте' })).toBeTruthy()
})

it('asks to sign in again from the notice when the session expired', async () => {
  const fetch = vi.spyOn(window, 'fetch').mockResolvedValue(new Response(null, { status: 404 }))
  const { bridge } = createFakeBridge()
  const signIn = vi.spyOn(bridge.session, 'signIn')
  const active = { id: 'alex', displayName: 'Алекс', nickname: 'Alex', avatarUrl: null, needsLogin: true }
  playScreen({ bridge, session: { nickname: 'Alex', uuid: 'u', activeAccountId: active.id, accounts: [active] } })
  const notice = screen.getByRole('region', { name: /Войди снова/ })
  await userEvent.click(within(notice).getByRole('button', { name: 'Войти снова' }))
  expect(signIn).toHaveBeenCalledExactlyOnceWith('alex')
  fetch.mockRestore()
})

it('explains the offline profile only in the local option tooltip, not inline', async () => {
  playScreen({ session: { nickname: 'Steve', uuid: 'u', accounts: [] } })
  await userEvent.click(screen.getByRole('button', { name: /Кто играет/ }))
  const menu = within(screen.getByRole('dialog', { name: 'Кто играет' }))
  expect(menu.getByText('Без входа в аккаунт')).toBeTruthy()
  expect(menu.queryByText('Подходит для одиночной игры и серверов без проверки лицензии.')).toBeNull()
  expect(menu.getByTitle('Подходит для одиночной игры и серверов без проверки лицензии.')).toBeTruthy()
})

it('shows keyboard shortcuts in the journal and settings tooltips', () => {
  playScreen({ session: { nickname: 'Steve', uuid: 'u' }, mac: true })
  expect(screen.getByRole('tooltip', { name: /Журнал/ }).textContent).toContain('⌘L')
  expect(screen.getByRole('tooltip', { name: /Настройки/ }).textContent).toContain('⌘,')
})

it('marks an unverified version, the version check and a missing version list in the version button', () => {
  const { rerender } = render(
    <PlayBar
      game={{ kind: 'idle', install: 'missing' }}
      install="missing"
      items={[{ id: '1.13', releaseTime: '', supported: false, install: 'missing' }]}
      selected="1.13"
      profile={null}
      noVersions={false}
      waking={false}
      pending={false}
      {...callbacks}
    />,
  )
  expect(screen.getByRole('button', { name: /Версия/ }).textContent).toContain('Не проверена')
  rerender(
    <PlayBar
      game={{ kind: 'checking', thenPlay: false, verify: false }}
      install="unknown"
      items={[{ id: '1.21.1', releaseTime: '', supported: true, install: 'installed' }]}
      selected="1.21.1"
      profile={null}
      noVersions={false}
      waking={false}
      pending={false}
      {...callbacks}
    />,
  )
  expect(screen.getByRole('button', { name: /Версия/ }).textContent).toContain('Проверяем файлы…')
  rerender(
    <PlayBar
      game={{ kind: 'error', retry: 'check', error: publicError('MANIFEST_UNAVAILABLE') }}
      install="unknown"
      items={[]}
      selected="1.21.1"
      profile={null}
      noVersions
      waking={false}
      pending={false}
      {...callbacks}
    />,
  )
  expect(screen.getByRole('button', { name: /Версия/ }).textContent).toContain('Не удалось загрузить список версий')
})

it('a saved nickname labels the player menu', () => {
  playScreen({ session: { nickname: 'Steve', uuid: 'u' } })
  expect(screen.getByRole('button', { name: 'Кто играет: Steve' })).toBeTruthy()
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

it('shows how far the update of the mods is in the bar of the start', () => {
  const bar = (game: GameState) => <PlayBar game={game} install="installed" items={[]} selected="1.21.1" profile={null} noVersions={false} waking={false} pending={false} {...callbacks} />
  const { rerender } = render(bar({ kind: 'launching' }))
  expect(screen.getByRole('progressbar').hasAttribute('value')).toBe(false)
  rerender(bar({ kind: 'launching', progress: 0.4 }))
  expect(screen.getByRole('progressbar', { name: 'Запускаем игру…' }).getAttribute('value')).toBe('40')
})
