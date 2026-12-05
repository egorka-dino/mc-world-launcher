import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { publicError } from '@shared/errors'
import type { IpcResult } from '@shared/ipc'
import type { SessionSummary, WorldAccount } from '@shared/session'
import { PlayerPicker } from '@renderer/components/PlayerPicker'
import { createFakeBridge } from '@renderer/dev/fakeBridge'

beforeAll(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false
      },
    },
  })
})
afterEach(cleanup)

function picker(session: SessionSummary = { nickname: 'Alex', uuid: 'local', accounts: [] }) {
  const { bridge } = createFakeBridge()
  render(<PlayerPicker bridge={bridge} disabled={false} session={session} onEdit={vi.fn()} />)
  return bridge
}

async function open() {
  const bridge = picker()
  const user = userEvent.setup()
  const opener = screen.getByRole('button', { name: 'Кто играет: Alex' })
  await user.click(opener)
  await user.click(screen.getByRole('button', { name: 'Войти через MC World' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Вход в аккаунт MC World' }))
  return { bridge, dialog, opener, user }
}

it('adds an account by passing a null account ID and returns to a retryable state after cancellation', async () => {
  const { bridge, dialog, opener, user } = await open()
  let settle: (result: IpcResult<void>) => void = () => undefined
  const signIn = vi.spyOn(bridge.session, 'signIn').mockImplementation(
    () =>
      new Promise((resolve) => {
        settle = resolve
      }),
  )
  const cancel = vi.spyOn(bridge.session, 'cancelSignIn').mockImplementation(async () => {
    settle({ ok: false, error: publicError('CANCELLED') })
    return { ok: true, value: undefined }
  })

  const start = dialog.getByRole('button', { name: 'Продолжить' })
  expect(document.activeElement).toBe(start)
  await user.keyboard('{Enter}')
  expect(signIn).toHaveBeenCalledExactlyOnceWith(null)
  expect(dialog.getByRole('status').textContent).toBe('Продолжи вход в браузере.')
  expect(document.activeElement).toBe(dialog.getByRole('button', { name: 'Отменить' }))
  await user.keyboard('{Enter}')
  expect(cancel).toHaveBeenCalledOnce()
  expect(dialog.getByRole('alert').textContent).toContain('Вход отменён')
  expect(document.activeElement).toBe(dialog.getByRole('button', { name: 'Повторить' }))
  expect(dialog.queryByRole('status')).toBeNull()
  await user.click(dialog.getByRole('button', { name: 'Отмена' }))
  expect(document.activeElement).toBe(opener)
})

it('shows existing errors and allows retry without leaving the dialog', async () => {
  const { bridge, dialog, opener, user } = await open()
  const signIn = vi
    .spyOn(bridge.session, 'signIn')
    .mockResolvedValueOnce({ ok: false, error: publicError('ACCOUNT_LOGIN_FAILED') })
    .mockResolvedValueOnce({ ok: true, value: undefined })

  await user.click(dialog.getByRole('button', { name: 'Продолжить' }))
  expect(dialog.getByRole('alert').textContent).toContain('Войти не получилось')
  await user.click(dialog.getByRole('button', { name: 'Повторить' }))
  expect(signIn.mock.calls).toEqual([[null], [null]])
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

const account = (over: Partial<WorldAccount> = {}): WorldAccount => ({
  id: 'alex', displayName: 'Алекс', nickname: 'Alex_99', avatarUrl: null, needsLogin: false, ...over,
})

async function menu(session: SessionSummary) {
  picker(session)
  await userEvent.click(screen.getByRole('button', { name: /Кто играет/ }))
  return within(screen.getByRole('dialog', { name: 'Кто играет' }))
}

it('names MC World on the sign-in button instead of Google', async () => {
  const signIn = (await menu({ nickname: 'Alex', uuid: 'local', accounts: [] })).getByRole('button', { name: 'Войти через MC World' })
  expect(signIn.textContent).not.toMatch(/google/i)
})

it.each([
  ['the signed-in account is active', { activeAccountId: 'alex', accounts: [account()] }],
  ['the player switched to a plain nickname', { activeAccountId: null, accounts: [account()] }],
  ['the site is unreachable but the session is kept', { activeAccountId: 'alex', accounts: [account({ needsLogin: true, offlineFallback: true })] }],
])('hides «Войти через MC World» while signed in: %s', async (_, over) => {
  const ui = await menu({ nickname: 'Alex_99', uuid: 'u', ...over })
  expect(ui.queryByRole('button', { name: 'Войти через MC World' })).toBeNull()
})

it('shows «Войти через MC World» again once the session has expired', async () => {
  const ui = await menu({ nickname: 'Alex_99', uuid: 'u', activeAccountId: null, accounts: [account({ needsLogin: true })] })
  expect(ui.getByRole('button', { name: 'Войти через MC World' })).toBeTruthy()
})

it('explains the browser step only as a tooltip on «Продолжить»', async () => {
  const { dialog } = await open()
  const intro = 'Сайт MC World откроется в браузере. Войди там, и аккаунт появится в лаунчере.'
  expect(dialog.queryByText(intro)).toBeNull()
  expect(dialog.getByRole('button', { name: 'Продолжить' }).title).toBe(intro)
})
