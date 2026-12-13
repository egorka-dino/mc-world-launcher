import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { publicError } from '@shared/errors'
import { ErrorBanner } from '@renderer/components/ErrorBanner'
import { ServersPanel } from '@renderer/components/ServersPanel'
import { InstallStatusLabel } from '@renderer/components/VersionSelect'
import { createFakeBridge } from '@renderer/dev/fakeBridge'

afterEach(cleanup)

/** Owner rule: an icon replaces a word only when the word stays as the tooltip and the accessible name. */
describe('icon-only controls keep their words as tooltip and accessible name', () => {
  it('error banner actions are icon buttons named and tooltipped with the former labels', () => {
    render(
      <ErrorBanner
        bridge={createFakeBridge().bridge}
        error={publicError('DOWNLOAD_FAILED')}
        showRecovery
        onRecover={vi.fn()}
        onDetails={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )
    for (const name of ['Подробнее', 'Скопировать диагностику', 'Закрыть']) {
      const button = screen.getByRole('button', { name })
      expect(button.textContent).toBe('')
      expect(button.parentElement?.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(name)
    }
    // The recovery action names a consequence, so it stays a word.
    expect(screen.getByRole('button', { name: 'Повторить' }).textContent).toBe('Повторить')
  })

  it('server status is an icon with the status word as its tooltip', () => {
    const handlers = { onRefresh: vi.fn(), onPlay: vi.fn(), onVersion: vi.fn(), onCancelWake: vi.fn() }
    render(
      <ServersPanel
        state={{
          servers: [{ id: 'mini', name: 'Мини-игры', address: 'mini.example', port: null, version: '26.3', status: 'offline', players: null }],
          source: 'network',
          fetchedAt: 1,
          loading: false,
          failed: false,
        }}
        gameVersion="26.3"
        versions={['26.3']}
        disabled={false}
        {...handlers}
      />,
    )
    expect(screen.getByTitle('Сервер спит').querySelector('svg')).toBeTruthy()
  })

  it('install state is an icon with the state word as its tooltip', () => {
    render(<InstallStatusLabel install="missing" />)
    expect(screen.getByTitle('Не установлена').querySelector('svg')).toBeTruthy()
  })
})
