import type { BrowserWindow, MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import type { GameController } from '@core/services/types'

/** Russian copy of DESIGN §6.1 `close.*` (the renderer's i18n is not available in main). */
export const CLOSE_COPY = {
  title: 'Остановить скачивание?',
  body: 'Скачанные файлы сохранятся, продолжим в следующий раз.',
  keep: 'Продолжить скачивание',
  quit: 'Закрыть',
}

/**
 * While an install runs, closing the window asks first (DESIGN §5.7): default button is "continue". Closing while the
 * game is running needs no question because the game is a separate process and keeps running.
 */
export function attachCloseGuard(
  win: BrowserWindow,
  controller: Pick<GameController, 'state' | 'cancel'> & { settled?: () => Promise<void> },
  showMessageBox: (win: BrowserWindow, options: MessageBoxOptions) => Promise<MessageBoxReturnValue>,
): void {
  let confirmed = false
  let asking = false
  win.on('close', (event) => {
    if (confirmed || controller.state().kind !== 'installing') return
    event.preventDefault()
    if (asking) return // one dialog at a time, however often the close button is pressed
    asking = true
    void showMessageBox(win, {
      type: 'question',
      message: CLOSE_COPY.title,
      detail: CLOSE_COPY.body,
      buttons: [CLOSE_COPY.keep, CLOSE_COPY.quit],
      defaultId: 0,
      cancelId: 0,
    }).then(async ({ response }) => {
      asking = false
      if (response !== 1) return
      confirmed = true
      controller.cancel()
      // Let the aborted install finish writing before the window (and the app) goes away.
      await controller.settled?.().catch(() => undefined)
      win.close()
    }, () => {
      asking = false
    })
  })
}
