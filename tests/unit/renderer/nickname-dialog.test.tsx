import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { NicknameDialog } from '@renderer/components/NicknameDialog'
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

async function open(play = true) {
  const { bridge } = createFakeBridge()
  const save = vi.spyOn(bridge.session, 'setNickname')
  const launch = vi.spyOn(bridge.game, 'primary').mockResolvedValue({ ok: true, value: undefined })
  function Example() {
    const [show, setShow] = useState(false)
    return (
      <>
        <button onClick={() => setShow(true)}>Открыть</button>
        {show && (
          <NicknameDialog
            initialName=""
            play={play}
            bridge={bridge}
            saveNickname={bridge.session.setNickname}
            onDismiss={() => setShow(false)}
            onPlayFailure={vi.fn()}
          />
        )}
      </>
    )
  }
  render(<Example />)
  const user = userEvent.setup()
  const opener = screen.getByRole('button', { name: 'Открыть' })
  await user.click(opener)
  return {
    opener,
    user,
    save,
    launch,
    input: screen.getByRole<HTMLInputElement>('textbox', { name: 'Имя игрока' }),
  }
}

it.each(['ab', 'abcdefghijklmnopq', 'Игорь'])(
  'preserves invalid nickname %s and leaves the bridge untouched',
  async (value) => {
    const { user, save, launch, input } = await open()
    expect(document.activeElement).toBe(input)
    await user.type(input, value)
    await user.keyboard('{Enter}')
    expect(input.value).toBe(value)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('От 3 до 16 символов: латинские буквы, цифры и _')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить и играть' }).disabled).toBe(true)
    expect(save).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  },
)

it('saves before launching on Enter and returns focus to the opener', async () => {
  const { opener, user, save, launch, input } = await open()
  await user.type(input, 'New_Steve')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(launch).toHaveBeenCalledOnce())
  expect(save).toHaveBeenCalledExactlyOnceWith('New_Steve')
  expect(save.mock.invocationCallOrder[0]).toBeLessThan(launch.mock.invocationCallOrder[0]!)
  expect(document.activeElement).toBe(opener)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('closes on the native Escape event with no changes and restores focus', async () => {
  const { opener, user, input, launch, save } = await open()
  await user.type(input, 'New_Steve')
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
  expect(document.activeElement).toBe(opener)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(save).not.toHaveBeenCalled()
  expect(launch).not.toHaveBeenCalled()
})

it('saves from Settings without starting the game', async () => {
  const { user, input, launch, save } = await open(false)
  await user.type(input, 'New_Steve')
  await user.click(screen.getByRole('button', { name: 'Сохранить' }))
  expect(save).toHaveBeenCalledExactlyOnceWith('New_Steve')
  expect(launch).not.toHaveBeenCalled()
})
