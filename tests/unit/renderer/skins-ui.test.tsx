import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { SessionSummary, WorldAccount } from '@shared/session'
import { App } from '@renderer/App'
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
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const heads = (root: ParentNode = document) => [...root.querySelectorAll('img')].map((i) => i.getAttribute('src'))
const account = (over: Partial<WorldAccount> = {}): WorldAccount => ({ id: 'a1', displayName: 'Алекс', nickname: 'Alex_99', avatarUrl: null, needsLogin: false, ...over })
const red = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const blue = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'
const imageUrl = (png: string) => `data:image/png;base64,${png}`
const headEndpoint = 'https://mc-world.egorka.fun/api/skins/head/Alex_99.png?size=64'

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
    const accountsList = [account(), account({ id: 'a2', nickname: 'RedstoneCat' }), account({ id: 'a3', nickname: null })]
    const session = { nickname: 'Alex_99', uuid: null, activeAccountId: 'a1', accounts: accountsList }
    render(<PlayerPicker bridge={bridge} session={session} accountHead={imageUrl(red)} disabled={false} onEdit={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Кто играет/ }))
    const accounts = within(screen.getByRole('dialog')).getByRole('list')
    expect(heads(accounts)).toEqual([imageUrl(red), 'https://mc-world.egorka.fun/api/skins/head/RedstoneCat.png?size=64'])
    expect(accounts.querySelectorAll('[data-testid="default-head"]')).toHaveLength(2) // no nickname yet + nickname only
  })
})

it('refreshes the same head URL in the picker and wardrobe after sign-in and on focus', async () => {
  const { bridge } = createFakeBridge()
  const signedIn = (id: string): SessionSummary =>
    ({ nickname: 'Alex_99', uuid: null, activeAccountId: id, accounts: [account({ id })] })
  const offline: SessionSummary = { nickname: 'Steve', uuid: null, activeAccountId: null, accounts: [] }
  vi.spyOn(bridge.session, 'get').mockResolvedValue({ ok: true, value: signedIn('a1') })
  let pushSession!: (session: SessionSummary) => void
  vi.spyOn(bridge.on, 'sessionChanged').mockImplementation((receive) => {
    pushSession = receive
    return () => undefined
  })
  vi.spyOn(bridge.session, 'signOut').mockImplementation(async () => {
    pushSession(offline)
    return { ok: true, value: undefined }
  })
  vi.spyOn(bridge.session, 'signIn').mockImplementation(async () => {
    pushSession(signedIn('a2'))
    return { ok: true, value: undefined }
  })
  let currentPng = red
  const fetchHead = vi.fn(async () => ({
    ok: true,
    headers: new Headers({ 'Content-Type': 'image/png' }),
    blob: async () => new Blob([Uint8Array.from(atob(currentPng), (byte) => byte.charCodeAt(0))], { type: 'image/png' }),
  }))
  vi.stubGlobal('launcher', bridge)
  vi.stubGlobal('fetch', fetchHead)

  const ui = userEvent.setup()
  render(<App />)
  await ui.click(await screen.findByRole('button', { name: 'Гардероб' }))
  // The wardrobe remounts for each account, so look the panel up again every time.
  const preview = () => screen.getByRole('region', { name: 'Модель игрока' })
  const picker = () => screen.getByRole('button', { name: /Кто играет: Alex_99/ })
  const expectHead = async (png: string) => waitFor(() => {
    expect(heads(preview())).toEqual([imageUrl(png)])
    expect(heads(picker())).toEqual([imageUrl(png)])
  })
  await expectHead(red)
  expect(fetchHead).toHaveBeenCalledTimes(1)

  await ui.click(picker())
  await ui.click(screen.getByRole('button', { name: 'Выйти' }))
  expect(heads(preview())).toEqual([])
  currentPng = blue
  await ui.click(within(screen.getByRole('dialog', { name: 'Кто играет' })).getByRole('button', { name: 'Войти через MC World' }))
  await ui.click(screen.getByRole('button', { name: 'Продолжить' }))
  await expectHead(blue)

  currentPng = red
  fireEvent.focus(window)
  await expectHead(red)
  expect(fetchHead.mock.calls).toEqual(Array.from({ length: 3 }, () =>
    [headEndpoint, expect.objectContaining({ cache: 'no-store', credentials: 'omit' })],
  ))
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
