import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LauncherBridge } from '@shared/ipc'
import { ScreenshotsScreen } from '../../../src/renderer/screens/ScreenshotsScreen'
import { useScreenshotFullscreen } from '../../../src/renderer/hooks/useScreenshotFullscreen'

let fullscreen: Element | null
let request: ReturnType<typeof vi.fn>
let exit: ReturnType<typeof vi.fn>

beforeEach(() => {
  fullscreen = null
  function change(element: Element | null) {
    fullscreen = element
    document.dispatchEvent(new Event('fullscreenchange'))
    return Promise.resolve()
  }
  request = vi.fn(function (this: HTMLElement) { return change(this) })
  exit = vi.fn(() => change(null))
  Object.defineProperties(document, {
    fullscreenElement: { configurable: true, get: () => fullscreen },
    exitFullscreen: { configurable: true, value: exit },
  })
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: request })
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'fullscreenElement')
  Reflect.deleteProperty(document, 'exitFullscreen')
  Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

function FullscreenHarness() {
  const state = useScreenshotFullscreen()
  return (
    <>
      <button ref={state.trigger} onClick={() => void state.toggle()}>Весь экран</button>
      <div
        ref={state.surface}
        tabIndex={-1}
        onPointerMove={state.revealControls}
        onFocus={state.revealControls}
        data-controls={state.controls ? '' : undefined}
        data-testid="surface"
      />
    </>
  )
}

describe('screenshot fullscreen', () => {
  it('reveals controls on entry, pointer movement and keyboard focus, and times them out again', () => {
    vi.useFakeTimers()
    render(<FullscreenHarness />)
    const trigger = screen.getByRole('button', { name: 'Весь экран' })
    const surface = screen.getByTestId('surface')
    fireEvent.click(trigger)
    expect(request).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(surface)
    expect(surface.hasAttribute('data-controls')).toBe(true)
    act(() => vi.advanceTimersByTime(1999))
    expect(surface.hasAttribute('data-controls')).toBe(true)
    act(() => vi.advanceTimersByTime(1))
    expect(surface.hasAttribute('data-controls')).toBe(false)
    fireEvent.pointerMove(surface)
    expect(surface.hasAttribute('data-controls')).toBe(true)
    act(() => vi.advanceTimersByTime(2000))
    expect(surface.hasAttribute('data-controls')).toBe(false)
    fireEvent.focusIn(surface)
    expect(surface.hasAttribute('data-controls')).toBe(true)
    fireEvent.click(trigger)
    expect(exit).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(trigger)
    expect(surface.hasAttribute('data-controls')).toBe(false)
  })

  it('keeps the active screenshot when toggling by button, F, double click and Escape', async () => {
    const list = [
      { id: 'one', takenAt: new Date(2026, 11, 29, 22).getTime() },
      { id: 'two', takenAt: new Date(2026, 11, 29, 21).getTime() },
    ]
    const gallery: LauncherBridge['screenshots'] = {
      list: async () => ({ ok: true, value: list }),
      image: vi.fn(async () => ({ ok: true as const, value: 'data:image/png;base64,abc' })),
      copy: vi.fn(),
      shareTelegram: vi.fn(async () => ({ ok: true as const, value: 'copied' as const })),
      reveal: vi.fn(),
      trash: vi.fn(),
      openFolder: vi.fn(),
    }
    render(<ScreenshotsScreen gallery={gallery} />)
    fireEvent.click((await screen.findAllByRole('button', { name: /Открыть скриншот/ }))[0]!)
    const dialog = screen.getByRole('dialog', { name: 'Просмотр скриншота' })
    const image = await within(dialog).findByRole('img', { name: /22:00/ })
    const share = within(dialog).getByRole('button', { name: 'Поделиться в Telegram' })
    expect(share.closest('.screenshots-viewer-actions')?.querySelector('button')).toBe(share)
    fireEvent.click(share)
    expect(await within(dialog).findByText('Картинка скопирована, вставь её в чат')).toBeTruthy()
    expect(gallery.shareTelegram).toHaveBeenCalledExactlyOnceWith('one')
    const fullscreenButton = within(dialog).getByRole('button', { name: 'Во весь экран' })
    fireEvent.click(fullscreenButton)
    expect(fullscreen).not.toBeNull()
    fireEvent.keyDown(image, { key: 'ArrowRight' })
    const next = await within(dialog).findByRole('img', { name: /21:00/ })
    fireEvent.keyDown(next, { key: 'Escape' })
    expect(fullscreen).toBeNull()
    expect(dialog).toContain(next)
    fireEvent.doubleClick(next)
    expect(fullscreen).not.toBeNull()
    fireEvent.doubleClick(next)
    expect(fullscreen).toBeNull()
    fireEvent.keyDown(fullscreenButton, { key: 'а', code: 'KeyF' })
    expect(fullscreen).not.toBeNull()
    fireEvent.keyDown(next, { key: 'f', code: 'KeyF' })
    expect(fullscreen).toBeNull()
    expect(within(dialog).getByText('2 / 2')).toBeTruthy()
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
