import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { WorldAccount } from '@shared/session'
import { PlayBar } from '@renderer/components/PlayBar'
import { PlayerHead } from '@renderer/components/PlayerHead'
import { PlayerPicker } from '@renderer/components/PlayerPicker'
import { PlayerCount } from '@renderer/components/ServersPanel'
import { createFakeBridge } from '@renderer/dev/fakeBridge'

beforeAll(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
})
afterEach(cleanup)

const heads = (root: ParentNode = document) => [...root.querySelectorAll('img')].map((i) => i.getAttribute('src'))
const account = (over: Partial<WorldAccount> = {}): WorldAccount => ({ id: 'a1', displayName: 'Алекс', nickname: 'Alex_99', avatarUrl: null, needsLogin: false, ...over })

describe('PlayerHead', () => {
  it('shows the head from the site for a nickname', () => {
    const { container } = render(<PlayerHead nickname="Alex_99" />)
    expect(heads(container)).toEqual(['https://mc-world.egorka.fun/api/skins/head/Alex_99.png?size=64'])
    expect(container.querySelector('img')!.getAttribute('alt')).toBe('')
  })

  it('falls back to the default head when the picture does not load', () => {
    const { container } = render(<PlayerHead nickname="Alex_99" />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByTestId('default-head')).toBeTruthy()
  })

  it('a new nickname is tried again after a failure', () => {
    const { container, rerender } = render(<PlayerHead nickname="Alex_99" />)
    fireEvent.error(container.querySelector('img')!)
    rerender(<PlayerHead nickname="RedstoneCat" />)
    expect(heads(container)).toEqual(['https://mc-world.egorka.fun/api/skins/head/RedstoneCat.png?size=64'])
  })

  it('shows the default head without a nickname', () => {
    const { container } = render(<PlayerHead nickname={null} />)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByTestId('default-head')).toBeTruthy()
  })
})

describe('heads next to the nickname', () => {
  const { bridge } = createFakeBridge()

  it('signed in: the account\'s head', () => {
    const { container } = render(<PlayerPicker bridge={bridge} disabled={false} onEdit={vi.fn()}
      session={{ nickname: 'Alex_99', uuid: null, activeAccountId: 'a1', accounts: [account()] }} />)
    expect(heads(container)).toEqual(['https://mc-world.egorka.fun/api/skins/head/Alex_99.png?size=64'])
  })

  it('nickname only: the default head, the site is not asked', () => {
    const { container } = render(<PlayerPicker bridge={bridge} disabled={false} onEdit={vi.fn()}
      session={{ nickname: 'Steve', uuid: null }} />)
    expect(heads(container)).toEqual([])
    expect(screen.getByTestId('default-head')).toBeTruthy()
  })

  it('the player popover shows a head next to each player name', async () => {
    render(<PlayerCount players={{ online: 2, max: 20 }} names={['Alex_99', 'RedstoneCat']} loading={false} enabled />)
    await userEvent.click(screen.getByRole('button', { name: '2 из 20 играют' }))
    expect(heads(screen.getByRole('dialog'))).toEqual([
      'https://mc-world.egorka.fun/api/skins/head/Alex_99.png?size=64',
      'https://mc-world.egorka.fun/api/skins/head/RedstoneCat.png?size=64',
    ])
  })
})

describe('«Кто играет» picker', () => {
  it('shows each account\'s head and the default head for playing with just a nickname', async () => {
    const { bridge } = createFakeBridge()
    const session = { nickname: 'Alex_99', uuid: null, activeAccountId: 'a1', accounts: [account(), account({ id: 'a2', displayName: 'Саша', nickname: null })] }
    render(<PlayerPicker bridge={bridge} session={session} disabled={false} onEdit={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Кто играет/ }))
    const accounts = within(screen.getByRole('dialog')).getByRole('list')
    expect(heads(accounts)).toEqual(['https://mc-world.egorka.fun/api/skins/head/Alex_99.png?size=64'])
    expect(accounts.querySelectorAll('[data-testid="default-head"]')).toHaveLength(2) // no nickname yet + nickname only
  })
})

describe('versions without skins', () => {
  const bar = { game: { kind: 'idle', install: 'installed' } as const, install: 'installed' as const, profile: null, noVersions: false, waking: false, pending: false, onPrimary: vi.fn(), onVersion: vi.fn() }
  const items = (id: string) => [{ id, supported: false, install: 'installed' as const, releaseTime: '2023-01-01' }]

  it('says gently that skins do not work in that version', () => {
    render(<PlayBar {...bar} items={items('1.20.1')} selected="1.20.1" />)
    expect(screen.getByText(/Скины в этой версии пока не работают/)).toBeTruthy()
  })

  it('says nothing for a version with skins', () => {
    render(<PlayBar {...bar} items={items('26.3')} selected="26.3" />)
    expect(screen.queryByText(/Скины в этой версии/)).toBeNull()
  })
})
