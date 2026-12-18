import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '@shared/settings'
import type { UpdateState } from '@shared/update'
import { createFakeBridge } from '@renderer/dev/fakeBridge'
import { UpdateBanner } from '@renderer/components/UpdateBanner'
import { WhatsNew } from '@renderer/components/WhatsNew'
import { ru } from '@renderer/i18n/ru'
import PlayScreen from '@renderer/screens/PlayScreen'
import SettingsScreen from '@renderer/screens/SettingsScreen'
import design from '../../../docs/DESIGN.md?raw'

afterEach(cleanup)

describe('update copy', () => {
  it('has every key of DESIGN §6.4 with the documented Russian text', () => {
    const table = design.split('### 6.4 Launcher update (v0.2)')[1]?.split('\n## ')[0] ?? ''
    const rows = [...table.matchAll(/^\| `(update\.\w+)` \| ([^|]+) \|/gm)]
    expect(rows.length).toBe(13)
    for (const [, key, text] of rows) expect(ru[key as keyof typeof ru], key).toBe(text!.trim())
  })
})

const ready = (canApplyNow = true): UpdateState => ({ kind: 'ready', version: '0.2.1', canApplyNow })
const manual: UpdateState = { kind: 'manual', version: '0.2.1', url: 'https://mc-world.egorka.fun/launcher' }
const notes = [
  { version: '0.14.0', changes: ['Можно посмотреть изменения.'] },
  { version: '0.13.0', changes: ['Ресурс-пак включается в настройках.'] },
]

beforeAll(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
})

function banner(update: Extract<UpdateState, { kind: 'ready' | 'manual' }>) {
  const onApply = vi.fn()
  const onDownload = vi.fn()
  const onDismiss = vi.fn()
  render(<UpdateBanner update={update} onApply={onApply} onDownload={onDownload} onDismiss={onDismiss} />)
  return { onApply, onDownload, onDismiss }
}

describe('UpdateBanner', () => {
  it('opens the offer with changes from both versions before installing', async () => {
    const { onApply } = banner({ kind: 'ready', version: '0.14.0', canApplyNow: true, notes })
    await userEvent.click(screen.getByRole('button', { name: 'Посмотреть обновление' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Обновление лаунчера' }))
    expect(dialog.getAllByRole('listitem').map((item) => item.textContent)).toEqual(notes.flatMap((note) => note.changes))
    expect(onApply).not.toHaveBeenCalled()
    await userEvent.click(dialog.getByRole('button', { name: 'Перезапустить и обновить' }))
    expect(onApply).toHaveBeenCalledTimes(1)
  })

  it('ready: status role, title, body, apply and dismiss', async () => {
    const { onApply, onDismiss } = banner({ kind: 'ready', version: '0.2.1', canApplyNow: true })
    const region = screen.getByRole('status')
    expect(within(region).getByText('Есть новая версия лаунчера: 0.2.1')).toBeTruthy()
    expect(within(region).getByText(ru['update.readyBody'])).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Перезапустить и обновить' }))
    expect(onApply).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('ready but busy: apply is disabled and the hint is shown', () => {
    banner({ kind: 'ready', version: '0.2.1', canApplyNow: false })
    expect((screen.getByRole('button', { name: 'Перезапустить и обновить' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(ru['update.busy'])).toBeTruthy()
  })

  it('manual: download button, no dismiss', async () => {
    const { onDownload } = banner({ kind: 'manual', version: '0.2.1', url: manual.kind === 'manual' ? manual.url : '' })
    expect(screen.getByText(ru['update.manualBody'])).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Скачать' }))
    expect(onDownload).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Закрыть' })).toBeNull()
  })
})

describe('WhatsNew', () => {
  it('dismisses the installed version in one action', async () => {
    const { bridge } = createFakeBridge()
    const dismiss = vi.spyOn(bridge.update, 'dismissWhatsNew')
    const onDismiss = vi.fn()
    render(<WhatsNew release={{ version: '0.14.0', notes }} update={bridge.update} onDismiss={onDismiss} />)
    const dialog = within(screen.getByRole('dialog', { name: 'Что нового' }))
    await userEvent.click(dialog.getByRole('button', { name: 'Понятно' }))
    expect(dismiss).toHaveBeenCalledOnce()
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})

function play(update: UpdateState | undefined, extra: { offline?: boolean; dismissed?: boolean } = {}) {
  const { bridge, scenario } = createFakeBridge()
  scenario(extra.offline ? 'offline' : 'installed')
  const apply = vi.spyOn(bridge.update, 'apply')
  const onDismissUpdate = vi.fn()
  const settings = defaultSettings({ totalMemoryMb: 16384, gameDir: '/g' })
  render(
    <PlayScreen
      bridge={bridge}
      settings={settings}
      session={{ nickname: 'Steve', uuid: 'u' }}
      game={{ kind: 'idle', install: 'installed' }}
      gameError={undefined}
      lastInstall="installed"
      versions={{ items: [{ id: '26.3', supported: true, releaseTime: 't', install: 'installed' }], source: extra.offline ? 'cache' : 'network', fetchedAt: 1 }}
      versionsError={undefined}
      updateSettings={bridge.settings.update}
      refreshVersions={() => undefined}
      onSettings={() => undefined}
      onNeedNickname={() => undefined}
      onOpenLogs={() => undefined}
      update={update}
      updateDismissed={extra.dismissed ?? false}
      onDismissUpdate={onDismissUpdate}
    />,
  )
  return { apply, onDismissUpdate }
}

describe('PlayScreen update banner', () => {
  it.each<[string, UpdateState]>([
    ['idle', { kind: 'idle' }],
    ['checking', { kind: 'checking' }],
    ['downloading', { kind: 'downloading', version: '0.2.1', percent: 40 }],
    ['error', { kind: 'error', code: 'UPDATE_CHECK_FAILED' }],
  ])('%s shows no banner on the play screen', (_n, update) => {
    play(update)
    expect(screen.queryByText(/Есть новая версия/)).toBeNull()
  })

  it('ready shows the banner and apply calls the bridge', async () => {
    const { apply } = play(ready())
    await userEvent.click(screen.getByRole('button', { name: 'Перезапустить и обновить' }))
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1))
  })

  it('the offline banner has priority over the update banner', () => {
    play(ready(), { offline: true })
    expect(screen.getByText(ru['offline.banner'])).toBeTruthy()
    expect(screen.queryByText(/Есть новая версия/)).toBeNull()
  })

  it('a dismissed ready banner stays hidden, a manual one cannot be dismissed', () => {
    play(ready(), { dismissed: true })
    expect(screen.queryByText(/Есть новая версия/)).toBeNull()
    cleanup()
    play(manual, { dismissed: true })
    expect(screen.getByText(/Есть новая версия/)).toBeTruthy()
  })

  it('manual opens the download page through window.open (the main process allow-lists the host)', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    play(manual)
    await userEvent.click(screen.getByRole('button', { name: 'Скачать' }))
    expect(open).toHaveBeenCalledWith('https://mc-world.egorka.fun/launcher', '_blank', 'noopener')
    open.mockRestore()
  })

  it('dismissing reports it', async () => {
    const { onDismissUpdate } = play(ready())
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(onDismissUpdate).toHaveBeenCalledTimes(1)
  })
})

function settings(update: UpdateState | undefined) {
  const { bridge } = createFakeBridge()
  const check = vi.spyOn(bridge.update, 'check')
  const apply = vi.spyOn(bridge.update, 'apply')
  render(
    <SettingsScreen
      bridge={bridge}
      game={{ kind: 'idle', install: 'installed' }}
      appInfo={{ version: '0.2.0', platform: 'darwin', arch: 'arm64', totalMemoryMb: 16384 }}
      appError={undefined}
      settings={defaultSettings({ totalMemoryMb: 16384, gameDir: '/g' })}
      settingsError={undefined}
      session={undefined}
      update={update}
      onBack={() => undefined}
      onEditNickname={() => undefined}
      updateSettings={bridge.settings.update}
    />,
  )
  return { check, apply }
}

describe('Settings launcher row', () => {
  it('idle: up to date, check button works', async () => {
    const { check } = settings({ kind: 'idle' })
    expect(screen.getByText('MC World Launcher 0.2.0')).toBeTruthy()
    expect(screen.getByText('Это последняя версия')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить обновления' }))
    expect(check).toHaveBeenCalledTimes(1)
  })

  it.each<[string, UpdateState, string]>([
    ['checking', { kind: 'checking' }, 'Проверяем…'],
    ['downloading', { kind: 'downloading', version: '0.2.1', percent: 47 }, 'Скачиваем обновление · 47 %'],
  ])('%s: status text and the check button is disabled', (_n, update, text) => {
    settings(update)
    expect(screen.getByText(text)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Проверить обновления' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('ready: shows the short status and apply', async () => {
    const { apply } = settings(ready())
    expect(screen.getByText('Обновление 0.2.1 готово')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Перезапустить и обновить' }))
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('ready but busy: apply disabled with the hint', () => {
    settings(ready(false))
    expect((screen.getByRole('button', { name: 'Перезапустить и обновить' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(ru['update.busy'])).toBeTruthy()
  })

  it('error: shows the error text; manual: offers the download', () => {
    settings({ kind: 'error', code: 'UPDATE_APPLY_FAILED' })
    expect(screen.getByText(ru['update.error'])).toBeTruthy()
    cleanup()
    settings(manual)
    expect(screen.getByRole('button', { name: 'Скачать' })).toBeTruthy()
  })
})
