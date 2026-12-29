import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { LauncherBridge } from '@shared/ipc'
import CatalogProjectDetails from '@renderer/screens/CatalogProjectDetails'

afterEach(cleanup)

it('renders translated Markdown and lets players return to the original without loading embedded HTML', async () => {
  const bridge: LauncherBridge['mods'] = {
    search: vi.fn(),
    list: vi.fn(),
    change: vi.fn(),
    skipped: vi.fn(),
    turnOn: vi.fn(),
    turnOffBroken: vi.fn(),
    restorePrevious: vi.fn(),
    moveOffer: vi.fn(),
    movePlan: vi.fn(),
    move: vi.fn(),
    stopMove: vi.fn(),
    hideMove: vi.fn(),
    details: async () => ({ ok: true, value: {
      body: '# Original\n\n<script>unsafe()</script>\n\n[Install](javascript:unsafe())',
      categories: ['optimization', 'fabric'],
      gallery: [{ url: 'https://cdn.modrinth.com/preview.webp', title: 'Preview' }],
      downloads: 123,
      supportedVersions: ['1.21.1'],
      compatible: true,
      url: 'https://modrinth.com/mod/AANobbMI',
    } }),
    translations: async () => ({ ok: true, value: [{ id: 'AANobbMI', text: '# Повышает FPS' }] }),
  }
  const { container } = render(<CatalogProjectDetails bridge={bridge} id="AANobbMI" kind="mod" version="1.21.1" />)
  expect(await screen.findByRole('heading', { name: 'Повышает FPS' })).toBeDefined()
  expect(screen.getByText('Оптимизация')).toBeDefined()
  expect(screen.getByRole('img', { name: 'Preview' })).toBeDefined()
  await userEvent.click(screen.getByRole('button', { name: 'Оригинал' }))
  expect(screen.getByRole('heading', { name: 'Original' })).toBeDefined()
  expect(screen.queryByRole('link', { name: 'Install' })).toBeNull()
  expect(container.querySelector('script')).toBeNull()
})
