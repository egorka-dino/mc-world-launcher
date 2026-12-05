import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { publicError } from '@shared/errors'
import type { IpcResult } from '@shared/ipc'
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

async function open() {
  const { bridge } = createFakeBridge()
  render(
    <PlayerPicker
      bridge={bridge}
      disabled={false}
      session={{ nickname: 'Alex', uuid: 'local', accounts: [] }}
      onEdit={vi.fn()}
    />,
  )
  const user = userEvent.setup()
  const opener = screen.getByRole('button', { name: 'Кто играет: Alex' })
  await user.click(opener)
  await user.click(screen.getByRole('button', { name: 'Войти через Google' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Вход через Google' }))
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
