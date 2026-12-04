/**
 * Links of the form `mcworld-launcher://...` only open or focus the launcher (v0.2, D7): a web page must not start a
 * game or change settings, so nothing in the link is read beyond its scheme. Platform-free: the registration of the
 * scheme itself is `CFBundleURLTypes` in Info.plist (electron-builder `protocols`).
 */
export const SCHEME = 'mcworld-launcher'

const MAX_LENGTH = 2048

export type DeepLinkAction = { action: 'open' }

export function parseDeepLink(raw: string): DeepLinkAction | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_LENGTH) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  return url.protocol === `${SCHEME}:` ? { action: 'open' } : null
}

export interface DeepLinkDeps {
  /** True once the app is ready and the container exists. macOS delivers the link that launched the app before that. */
  ready(): boolean
  /** Show, restore if minimised and focus the main window; create it when it does not exist. Never throws. */
  reveal(): void
  /** Only the action is logged, never the URL. */
  log(action: DeepLinkAction['action']): void
}

export function createDeepLinkHandler(deps: DeepLinkDeps): { onUrl(raw: string): void; onReady(): void } {
  let pending = false
  const handle = (): void => {
    deps.log('open')
    deps.reveal()
  }
  return {
    onUrl(raw) {
      if (!parseDeepLink(raw)) return
      if (deps.ready()) handle()
      else pending = true
    },
    /** Call right after the app is ready and the window is open. */
    onReady() {
      if (!pending) return
      pending = false
      handle()
    },
  }
}
