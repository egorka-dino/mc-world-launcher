import { BrowserWindow, ipcMain } from 'electron'
import type { IpcMainEvent } from 'electron'
import type { NetCommand, NetEvent } from '@adapters/p2p/worker'

const PAGE = 'data:text/html;charset=utf-8,<!doctype html><title>mcwl-net</title>'

/**
 * The hidden window that runs the friends networking (WebRTC needs Chromium). It loads an empty built-in page, can never
 * navigate or open windows, and its preload is the only code in it. Created on first use, closed with the launcher.
 */
export class NetWindow {
  private win: BrowserWindow | null = null
  private ready: Promise<void> | null = null
  private readonly listeners = new Set<(e: NetEvent) => void>()

  constructor(private readonly preloadPath: string) {
    ipcMain.on('net:event', (event: IpcMainEvent, e: NetEvent) => {
      if (!this.win || event.sender !== this.win.webContents) return
      for (const cb of [...this.listeners]) cb(e)
    })
  }

  onEvent(cb: (e: NetEvent) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  async send(cmd: NetCommand): Promise<void> {
    await this.open()
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('net:command', cmd)
  }

  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
    this.ready = null
  }

  private open(): Promise<void> {
    if (this.ready && this.win && !this.win.isDestroyed()) return this.ready
    const win = new BrowserWindow({
      show: false,
      width: 200,
      height: 100,
      webPreferences: {
        preload: this.preloadPath,
        // The preload needs Node's `net` for the localhost game sockets; the page itself has no code and no Node.
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        webSecurity: true,
      },
    })
    this.win = win
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // Chromium's default policy, stated explicitly: every interface may be used, so ICE can find a direct path.
    win.webContents.setWebRTCIPHandlingPolicy('default')
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null
        this.ready = null
      }
    })
    this.ready = new Promise<void>((resolve) => {
      const off = this.onEvent((e) => {
        if (e.t !== 'ready') return
        off()
        resolve()
      })
      void win.loadURL(PAGE)
    })
    return this.ready
  }
}
