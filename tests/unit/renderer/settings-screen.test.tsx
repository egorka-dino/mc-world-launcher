import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { GameState } from '@shared/lifecycle'
import type { SessionSummary } from '@shared/session'
import { defaultSettings } from '@shared/settings'
import { App } from '@renderer/App'
import { createFakeBridge } from '@renderer/dev/fakeBridge'
import SettingsScreen from '@renderer/screens/SettingsScreen'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function show(totalMemoryMb: number, game: GameState = { kind: 'idle', install: 'installed' }, session?: SessionSummary) {
  const { bridge, setAccounts } = createFakeBridge()
  if (session?.accounts) setAccounts(session.accounts, session.activeAccountId ?? null)
  const updateSettings = vi.spyOn(bridge.settings, 'update')
  const onBack = vi.fn()
  const appInfo = { version: '0.1.0', platform: 'darwin', arch: 'arm64', totalMemoryMb } as const
  const settings = defaultSettings({ totalMemoryMb, gameDir: '/Users/Player/game' })
  render(
    <SettingsScreen
      bridge={bridge}
      game={game}
      appInfo={appInfo}
      appError={undefined}
      settings={settings}
      settingsError={undefined}
      session={session}
      onBack={onBack}
      onEditNickname={vi.fn()}
      updateSettings={bridge.settings.update}
    />,
  )
  return { bridge, onBack, updateSettings }
}

it.each([
  [8192, '6144'],
  [32768, '16384'],
])('honors the memory ceiling on a machine with %s MB', (total, max) => {
  show(total)
  const slider = screen.getByRole<HTMLInputElement>('slider', { name: 'Память для игры' })
  expect(slider.max).toBe(max)
  expect(slider.step).toBe('512')
})

it('saves half-GB arrow-key steps and a full GB for PageUp', async () => {
  const { updateSettings } = show(8192)
  const slider = screen.getByRole('slider')
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  fireEvent.change(slider, { target: { value: '2560' } })
  expect(updateSettings).not.toHaveBeenCalled()
  fireEvent.keyUp(slider, { key: 'ArrowRight' })
  await waitFor(() => expect(updateSettings).toHaveBeenLastCalledWith({ memoryMb: 2560 }))
  fireEvent.keyDown(slider, { key: 'PageUp' })
  fireEvent.keyUp(slider, { key: 'PageUp' })
  await waitFor(() => expect(updateSettings).toHaveBeenLastCalledWith({ memoryMb: 3072 }))
})

it('preserves an invalid custom Java path without saving it', async () => {
  const { bridge, updateSettings } = show(8192)
  const user = userEvent.setup()
  vi.spyOn(bridge.dialog, 'pickJava').mockResolvedValue({ ok: true, value: '/jdk-17/bin/java' })
  await user.selectOptions(screen.getByRole('combobox', { name: 'Java' }), 'custom')
  await user.click(screen.getByRole('button', { name: 'Выбрать…' }))
  const error = await screen.findByRole('alert')
  expect(error.textContent).toContain('Нужна Java 21, а выбрана Java 17')
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Свой файл Java' }).value).toBe(
    '/jdk-17/bin/java',
  )
  expect(updateSettings).not.toHaveBeenCalled()
})

it('locks settings that affect the game while running and supports Esc to go back', async () => {
  const { onBack } = show(8192, { kind: 'running', pid: 1, startedAt: Date.now() })
  const user = userEvent.setup()
  expect(screen.getByRole<HTMLInputElement>('slider').matches(':disabled')).toBe(true)
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Java' }).matches(':disabled')).toBe(
    true,
  )
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Папка игры' }).disabled).toBe(true)
  expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Показывать непроверенные версии' }).disabled).toBe(false)
  const packs = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Ресурспак' })
  expect(packs.disabled).toBe(false)
  expect(packs.value).toBe('none')
  await user.keyboard('{Escape}')
  expect(onBack).toHaveBeenCalledOnce()
})

it('offers no pack first, then only Workshop when signed out', async () => {
  const { updateSettings } = show(8192)
  const packs = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Ресурспак' })
  expect([...packs.options].map((option) => option.label)).toEqual(['Без пака', 'Пак Мастерской'])
  expect(packs.value).toBe('none')
  await userEvent.setup().selectOptions(packs, 'workshop')
  expect(updateSettings).toHaveBeenLastCalledWith({ resourcePack: 'workshop' })
})

it('loads the selected account’s pack choices and saves the chosen set ID', async () => {
  const { updateSettings } = show(8192, undefined, {
    nickname: 'Player', uuid: null, activeAccountId: 'player',
    accounts: [{ id: 'player', nickname: 'Player', displayName: 'Player', avatarUrl: null, needsLogin: false }],
  })
  const option = await screen.findByRole('option', { name: 'Пластинки и картины' })
  await userEvent.setup().selectOptions(screen.getByRole('combobox', { name: 'Ресурспак' }), option)
  expect(updateSettings).toHaveBeenLastCalledWith({ resourcePack: 'set:music' })
})

it('reloads the pack catalog when settings reopen so later builds appear', async () => {
  const { bridge, setAccounts } = createFakeBridge()
  setAccounts([{ id: 'player', nickname: 'Player', displayName: 'Player', avatarUrl: null, needsLogin: false }], 'player')
  const catalog = vi.spyOn(bridge.settings, 'resourcePacks').mockResolvedValueOnce({
    ok: true, value: [{ id: 'workshop', name: 'Пак Мастерской' }],
  })
  vi.stubGlobal('launcher', bridge)
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: 'Настройки' }))
  const picker = await screen.findByRole('combobox', { name: 'Ресурспак' })
  await waitFor(() => expect(picker.getAttribute('aria-busy')).toBe('false'))
  expect(screen.queryByRole('option', { name: 'Пластинки и картины' })).toBeNull()
  expect(catalog).toHaveBeenCalledTimes(1)
  await user.click(screen.getByRole('button', { name: 'Главная' }))
  await user.click(screen.getByRole('button', { name: 'Настройки' }))
  expect(await screen.findByRole('option', { name: 'Пластинки и картины' })).toBeTruthy()
  expect(catalog).toHaveBeenCalledTimes(2)
})

it('labels the Java by the origin the service reports, not by a guess from its path (review P3)', async () => {
  const { bridge } = createFakeBridge()
  const probe = { path: '/anywhere/else/bin/java', version: '21.0.13.1', major: 21, arch: 'arm64' as const }
  for (const [origin, label] of [['managed', 'скачана лаунчером'], ['system', 'найдена на компьютере']] as const) {
    cleanup()
    vi.spyOn(bridge.java, 'detect').mockResolvedValue({ ok: true, value: [{ ...probe, origin }] })
    const appInfo = { version: '0.1.0', platform: 'darwin', arch: 'arm64', totalMemoryMb: 16384 } as const
    render(
      <SettingsScreen bridge={bridge} game={{ kind: 'idle', install: 'installed' }} appInfo={appInfo} appError={undefined}
        settings={{ ...defaultSettings({ totalMemoryMb: 16384, gameDir: '/Users/Player/game' }), selectedVersion: '1.21.1' }} settingsError={undefined} session={undefined}
        onBack={vi.fn()} onEditNickname={vi.fn()} updateSettings={bridge.settings.update} />,
    )
    expect(await screen.findByText(new RegExp(label))).toBeTruthy()
  }
})

it('Java display follows the selected version: 26.3 shows Java 25 and never Java 21', async () => {
  const { bridge } = createFakeBridge()
  const j = (major: number) => ({ path: `/j${major}/bin/java`, version: `${major}.0.1`, major, arch: 'arm64' as const, origin: 'managed' as const })
  vi.spyOn(bridge.java, 'detect').mockResolvedValue({ ok: true, value: [j(21), j(25)] })
  const appInfo = { version: '0.1.0', platform: 'darwin', arch: 'arm64', totalMemoryMb: 16384 } as const
  render(
    <SettingsScreen bridge={bridge} game={{ kind: 'idle', install: 'installed' }} appInfo={appInfo} appError={undefined}
      settings={defaultSettings({ totalMemoryMb: 16384, gameDir: '/Users/Player/game' })} settingsError={undefined} session={undefined}
      onBack={vi.fn()} onEditNickname={vi.fn()} updateSettings={bridge.settings.update} />,
  )
  expect(await screen.findByText(/скачана лаунчером/)).toBeTruthy()
  expect(screen.getByText(/25\.0\.1/)).toBeTruthy()
  expect(screen.queryByText(/21\.0\.1/)).toBeNull()
})

it('anchors the visually hidden switch inputs within the settings page', () => {
  show(16384)
  for (const toggle of screen.getAllByRole('switch')) expect(toggle.closest('.settings-page')).toBeTruthy()
})

it('keeps helper captions out of the page and offers them as tooltips; only the memory warning stays inline', () => {
  show(8192)
  for (const caption of [/В компьютере/, /Миры и скриншоты/, /могут не запуститься/]) expect(screen.queryByText(caption)).toBeNull()
  expect(screen.getByRole('slider', { name: 'Память для игры' }).title).toBe('В компьютере 8 ГБ. Рекомендуем 2 ГБ.')
  expect(screen.getByTitle('Миры и скриншоты хранятся здесь. Лаунчер их не удаляет.')).toBeTruthy()
  expect(screen.getByTitle('Эти версии могут не запуститься.')).toBeTruthy()
  const slider = screen.getByRole('slider')
  fireEvent.change(slider, { target: { value: '6144' } })
  expect(screen.getByText('Много памяти: компьютер может тормозить.')).toBeTruthy()
})
