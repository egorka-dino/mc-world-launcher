import { BrowserWindow, shell } from 'electron'
import type { BrowserWindowConstructorOptions } from 'electron'

/** Hosts the launcher may open in the system browser (ARCHITECTURE §2). */
const EXTERNAL_HOST_ALLOW_LIST = ['mc-world.egorka.fun']

export function isAllowedExternalUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && EXTERNAL_HOST_ALLOW_LIST.includes(url.hostname)
  } catch {
    return false
  }
}

/** Pure: the exact BrowserWindow options required by ARCHITECTURE §2. */
export function mainWindowOptions(preloadPath: string): BrowserWindowConstructorOptions {
  return {
    width: 1000,
    height: 650,
    minWidth: 800,
    minHeight: 550,
    resizable: true,
    show: false,
    title: 'MC World Launcher',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#1a1d22',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  }
}

export function createMainWindow(preloadPath: string, rendererTarget: { url: string } | { file: string }): BrowserWindow {
  const win = new BrowserWindow(mainWindowOptions(preloadPath))

  win.once('ready-to-show', () => win.show())

  // Navigation is blocked; the renderer is a single page.
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if ('url' in rendererTarget) void win.loadURL(rendererTarget.url)
  else void win.loadFile(rendererTarget.file)
  return win
}
