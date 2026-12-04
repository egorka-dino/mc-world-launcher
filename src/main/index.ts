import { app } from 'electron'
import type { BrowserWindow } from 'electron'
import { fileURLToPath } from 'node:url'
import { createMainWindow } from './window'

// Must run before app.getPath('userData') is read anywhere (ARCHITECTURE §7).
app.setName('MC World Launcher')

const preloadPath = fileURLToPath(new URL('../preload/index.cjs', import.meta.url))
const rendererFile = fileURLToPath(new URL('../renderer/index.html', import.meta.url))

let mainWindow: BrowserWindow | null = null

function openMainWindow(): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  mainWindow = createMainWindow(preloadPath, devUrl ? { url: devUrl } : { file: rendererFile })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

if (!app.requestSingleInstanceLock()) {
  // First layer of duplicate-launch prevention: the running instance handles it.
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('activate', () => {
    if (!mainWindow) openMainWindow()
  })
  void app.whenReady().then(openMainWindow)
}
