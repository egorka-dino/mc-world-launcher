import type { BrowserWindow, Rectangle } from 'electron'
import type { WindowPrefs } from '@shared/settings'

export interface DisplayLike {
  workArea: Rectangle
}

/** Saved geometry made safe: size at least the minimum, position dropped when it would be off every screen. */
export function restoreBounds(prefs: WindowPrefs, displays: readonly DisplayLike[]): { width: number; height: number; x?: number; y?: number } {
  const width = Math.max(800, prefs.width)
  const height = Math.max(550, prefs.height)
  const { x, y } = prefs
  if (x === undefined || y === undefined) return { width, height }
  // Visible enough: the title bar area (top-left 100×40 px) lies inside some display.
  const visible = displays.some(({ workArea: a }) => x + 100 > a.x && x < a.x + a.width - 100 && y >= a.y - 10 && y < a.y + a.height - 40)
  return visible ? { width, height, x, y } : { width, height }
}

export interface WindowPrefsStore {
  update(patch: { window: Partial<WindowPrefs> }): unknown
}

/**
 * Persist size, position and maximized state: debounced while resizing/moving and always on close. Uses the normal
 * (not maximized) bounds so a maximized window restores to its previous size.
 */
export function attachWindowPrefs(win: BrowserWindow, store: WindowPrefsStore, debounceMs = 500): void {
  let timer: NodeJS.Timeout | null = null
  const save = (): void => {
    if (win.isDestroyed()) return
    const b = win.getNormalBounds()
    store.update({ window: { width: b.width, height: b.height, x: b.x, y: b.y, maximized: win.isMaximized() } })
  }
  const later = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(save, debounceMs)
  }
  win.on('resize', later)
  win.on('move', later)
  win.on('close', () => {
    if (timer) clearTimeout(timer)
    save()
  })
}
