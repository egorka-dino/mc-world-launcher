import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { VersionList } from '@shared/versions'
import { BuildsScreen } from '@renderer/screens/BuildsScreen'

afterEach(cleanup)

const versions = {
  source: 'network',
  fetchedAt: 1,
  items: [
    { id: '26.3', supported: true, install: 'missing', releaseTime: '2026-11-30' },
    { id: '1.21.1', supported: true, install: 'installed', releaseTime: '2024-08-08' },
  ],
} satisfies VersionList

it('displays the stored version as selected and changes versions through the shared launch selection', async () => {
  const onSelect = vi.fn()
  render(<BuildsScreen selected="26.3" install="missing" versions={versions} error={undefined}
    disabled={false} onSelect={onSelect} onRefresh={vi.fn()} />)
  expect(screen.getByRole('button', { name: /26\.3/ }).getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(screen.getByRole('button', { name: /1\.21\.1/ }))
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('1.21.1')
})

it('distinguishes loading, empty and failed version lists and offers retry', async () => {
  const props = { selected: '26.3', install: 'missing' as const, disabled: false, onSelect: vi.fn(), onRefresh: vi.fn() }
  const view = render(<BuildsScreen {...props} versions={undefined} error={undefined} />)
  expect(screen.getByRole('status').textContent).toContain('Загружаем')
  view.rerender(<BuildsScreen {...props} versions={{ ...versions, items: [] }} error={undefined} />)
  expect(screen.getByText('Нет доступных версий Minecraft.')).toBeTruthy()
  view.rerender(<BuildsScreen {...props} versions={undefined} error="MANIFEST_UNAVAILABLE" />)
  expect(screen.getByRole('alert').textContent).toContain('Не удалось загрузить версии')
  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  expect(props.onRefresh).toHaveBeenCalledOnce()
})
