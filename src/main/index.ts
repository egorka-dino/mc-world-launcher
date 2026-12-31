import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { totalmem, homedir } from 'node:os'
import { app, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, powerMonitor, safeStorage, screen, shell } from 'electron'
import type { BrowserWindow } from 'electron'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createElectronStore } from '@adapters/store/electronStore'
import { assertAllowedGameDir } from '@adapters/paths'
import changelog from '../../CHANGELOG.md?raw'
import { parseReleaseNotes } from '@shared/releaseNotes.mjs'
import { errorCodeSchema, LauncherError } from '@shared/errors'
import type { ErrorCode } from '@shared/errors'
import { INVOKE_CHANNELS } from '@shared/ipc'
import { DOWNLOAD_PAGE_URL } from '@shared/release'
import type { JoinLink } from '@shared/joinLinks'
import type { SeedWorldLink } from '@shared/seedWorld'
import { createDeepLinkHandler, parseDeepLink } from './deepLink'
import { createContainer } from './container'
import type { Container } from './container'
import { createIpcHandlers, isTrustedSender } from './ipc'
import { Screenshots } from './screenshots'
import { shareToTelegram, TELEGRAM_PROTOCOL, telegramProcess } from './telegramShare'
import { UpdateService } from './update/UpdateService'
import { e2eOverrides, resolveFeedUrl, resolveServersUrl, resolveSiteOrigin } from './update/feedUrl'
import { MacZipUpdater } from './update/macZipUpdater'
import { manualUpdater } from './update/manualUpdater'
import { ReleaseNotesHistory } from './update/releaseNotes'
import { reportUpdateCheck } from './update/reportCheck'
import { WindowsNsisUpdater } from './update/windowsNsisUpdater'
import { createLogBatcher, createStatePusher } from './throttle'
import { attachCloseGuard } from './closeGuard'
import { createMainWindow } from './window'
import { NetWindow } from './friends/netWindow'
import { attachWindowPrefs, restoreBounds } from './windowPrefs'

// Must run before app.getPath('userData') is read anywhere (ARCHITECTURE §7).
app.setName('MC World Launcher')
if (process.platform === 'win32') app.setAppUserModelId('fun.egorka.mcworld.launcher')
// Local update test builds only (`--mode e2e`): an isolated data folder and a DevTools port; both are removed from releases.
const e2e = e2eOverrides(process.env)
if (e2e.userDataDir) app.setPath('userData', e2e.userDataDir)
if (e2e.debugPort) app.commandLine.appendSwitch('remote-debugging-port', e2e.debugPort)

const preloadPath = fileURLToPath(new URL('../preload/index.cjs', import.meta.url))
const netPreloadPath = fileURLToPath(new URL('../preload/netWorker.cjs', import.meta.url))
// Friends servers (experimental): Chromium hides this computer's LAN addresses behind mDNS names in WebRTC. Real addresses
// let two launchers on the same network connect directly even where mDNS does not work. Only the hidden network window uses WebRTC.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns')
const netWindow = new NetWindow(netPreloadPath)
const rendererFile = fileURLToPath(new URL('../renderer/index.html', import.meta.url))

/** The renderer dev server is honoured only in development; a packaged app ignores ELECTRON_RENDERER_URL. */
const rendererDevUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']

let mainWindow: BrowserWindow | null = null
let container: Container | null = null
let ipcRegistered = false
let updateService: UpdateService | null = null
let seedWorldLink: SeedWorldLink | null = null
let joinLink: { link: JoinLink | null } | null = null

/** Dev only. The whole branch (and the variable name) is removed from production bundles. */
function devFakeError(): ErrorCode | undefined {
  if (!import.meta.env.DEV) return undefined
  const parsed = errorCodeSchema.safeParse(process.env['MCWL_FAKE_ERROR'])
  return parsed.success ? parsed.data : undefined
}

function buildContainer(store: ReturnType<typeof createElectronStore>): Container {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const platform = process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'darwin'
  return createContainer({
    userDataDir: app.getPath('userData'),
    home: homedir(),
    appVersion: app.getVersion(),
    system: { platform, arch, totalMemoryMb: Math.round(totalmem() / 1024 / 1024) },
    store,
    fakeError: devFakeError(),
    updateState: () => updateService?.state() ?? { kind: 'idle' },
    serversUrl: resolveServersUrl(process.env),
    siteOrigin: resolveSiteOrigin(process.env),
    releaseFetch: e2e.releasesVia ? (url, init) => fetch(`${e2e.releasesVia}?${new URLSearchParams({ url: String(url) }).toString()}`, init) : undefined,
    net: netWindow,
    isUpdating: () => updateService?.isApplying() ?? false,
    coordinatorUrl: e2e.coordinatorUrl,
    onlyCandidates: e2e.onlyCandidates,
    accountPlatform: {
      secrets: {
        available: async () => process.platform !== 'linux' && await safeStorage.isAsyncEncryptionAvailable(),
        encrypt: (token) => safeStorage.encryptStringAsync(token),
        decrypt: async (ciphertext) => (await safeStorage.decryptStringAsync(ciphertext)).result,
      },
      openExternal: e2e.openVia
        ? async (url) => { await (await fetch(`${e2e.openVia}?${new URLSearchParams({ url }).toString()}`)).body?.cancel() }
        : (url) => shell.openExternal(url, { activate: true }),
    },
  })
}

/** E2E only: open the nickname editor, capture its validation states and measure the window layout. */
async function uiCheck(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  await sleep(2500)
  const w = mainWindow
  if (!w) return
  await w.webContents.executeJavaScript("document.querySelector('.profile-trigger')?.click()")
  await sleep(200)
  await w.webContents.executeJavaScript("document.querySelector('[data-action=edit-nickname]')?.click()")
  await sleep(200)
  const measure = (): Promise<string> =>
    w.webContents.executeJavaScript(`JSON.stringify((() => {
      const r = (el) => { const b = el?.getBoundingClientRect(); return b && { top: Math.round(b.top), height: Math.round(b.height), left: Math.round(b.left) } }
      const input = document.querySelector('dialog[open] input')
      return { header: r(document.querySelector('header')), brand: r(document.querySelector('header img')), input: r(input), hint: r(document.querySelector('dialog[open] [id$="-hint"]')), select: r(document.querySelector('.version-trigger')), play: r(document.querySelector('.ui-button-play')) }
    })())`)
  const type = (text: string): Promise<unknown> =>
    w.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('dialog[open] input'); el.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)})
      el.dispatchEvent(new Event('input', { bubbles: true })); el.blur()
    })()`)
  const lines: string[] = []
  let i = 0
  for (const [label, text] of [['empty', ''], ['invalid-a', 'a'], ['valid-Steve', 'Steve'], ['invalid-long-chars', 'Ab#$'], ['valid-Alex_99', 'Alex_99'], ['empty-again', '']] as const) {
    await type(text)
    await sleep(500)
    writeFileSync(join(dir, `${String(i++).padStart(2, '0')}-name-${label}.png`), (await w.webContents.capturePage()).toPNG())
    lines.push(`${label}\t${await measure()}`)
  }
  const pos = process.platform === 'darwin' ? w.getWindowButtonPosition() : null
  lines.push(`trafficLights\t${JSON.stringify(pos)}`)
  writeFileSync(join(dir, 'layout.tsv'), lines.join('\n') + '\n')
}

/** Local update test builds only (`--mode e2e`): auto-apply and window-only captures; inert in releases (the overrides it reads are always empty there). */
function wireE2e(service: UpdateService): void {
  if (e2e.uiShotDir) void uiCheck(e2e.uiShotDir)
  if (!e2e.autoApply && !e2e.quitAfterCheck && !e2e.shotDir) return
  const dir = e2e.shotDir
  if (dir) mkdirSync(dir, { recursive: true })
  let n = 0
  let lastKind = ''
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const shoot = async (label: string): Promise<void> => {
    if (!dir || !mainWindow) return
    const img = await mainWindow.webContents.capturePage()
    writeFileSync(join(dir, `${String(n++).padStart(2, '0')}-${label}.png`), img.toPNG())
  }
  const press = (keyCode: string, modifiers: ('meta')[] = []): void => {
    mainWindow?.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    mainWindow?.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }
  service.subscribe((s) => {
    if (s.kind === lastKind || s.kind === 'checking') return
    lastKind = s.kind
    if (dir) {
      void (async () => {
        await sleep(1000)
        await shoot(`${s.kind}-play`)
        press(',', ['meta'])
        await sleep(700)
        await mainWindow?.webContents.executeJavaScript("document.querySelector('main')?.scrollTo(0, 99999)")
        await sleep(300)
        await shoot(`${s.kind}-settings`)
        press('Escape')
      })()
    }
    if (e2e.autoApply && s.kind === 'ready') setTimeout(() => void service.apply(), 5000)
    if (e2e.quitAfterCheck && (s.kind === 'ready' || s.kind === 'error')) setImmediate(() => app.quit())
  })
}

function registerIpc(c: Container, update: UpdateService): void {
  if (ipcRegistered) return
  ipcRegistered = true
  const openPath = async (path: string) => {
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  }
  const decodeScreenshot = (bytes: Buffer) => {
    const image = nativeImage.createFromBuffer(bytes)
    if (image.isEmpty()) throw new LauncherError('SCREENSHOT_UNREADABLE')
    return image
  }
  const screenshots = new Screenshots(
    () => assertAllowedGameDir(c.settings.get().gameDir, homedir(), process.env['APPDATA']),
    {
      thumbnail(bytes) {
        const image = decodeScreenshot(bytes)
        const { width, height } = image.getSize()
        const scale = Math.min(1, 520 / width, 310 / height)
        if (scale === 1) return image.toDataURL()
        return image.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
        }).toDataURL()
      },
      validate: decodeScreenshot,
      async copy(bytes) {
        decodeScreenshot(bytes)
        const png = new Blob([new Uint8Array(bytes)], { type: 'image/png' })
        await clipboard.write([new ClipboardItem({ 'image/png': png })])
      },
      shareTelegram: (checkedPath, copy) => shareToTelegram({
        ...telegramProcess,
        platform: process.platform,
        appData: app.getPath('appData'),
        protocolPath: async () => (await app.getApplicationInfoForProtocol(TELEGRAM_PROTOCOL).catch(() => undefined))?.path,
        protocolName: () => app.getApplicationNameForProtocol(TELEGRAM_PROTOCOL),
        openProtocol: () => shell.openExternal(TELEGRAM_PROTOCOL),
      }, checkedPath, copy),
      openFolder: openPath,
      reveal: (path) => shell.showItemInFolder(path),
      trash: (path) => shell.trashItem(path),
    },
  )
  const handlers = createIpcHandlers({
    appInfo: c.appInfo,
    settings: c.settings,
    screenshots,
    listResourcePacks: c.listResourcePacks,
    mods: c.mods,
    plugins: c.plugins,
    configs: c.configs,
    session: c.session,
    accounts: c.session.accounts,
    wardrobe: c.wardrobe,
    focusAfterLogin: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      if (process.platform === 'darwin') app.focus({ steal: true })
      mainWindow.show()
      mainWindow.focus()
    },
    versions: c.versions,
    java: c.java,
    servers: c.servers,
    controller: c.controller,
    diagnostics: c.diagnostics,
    playtime: c.playtime,
    update,
    redact: c.redact,
    approveJava: c.approveJava,
    friends: c.friends,
    external: c.external,
    missingMods: c.missingMods,
    takeSeedWorldLink: () => {
      const link = seedWorldLink
      seedWorldLink = null
      return link
    },
    takeJoinLink: () => {
      const link = joinLink
      joinLink = null
      return link
    },
    joinLinks: c.joinLinks,
    platform: {
      async pickJava() {
        const opts = {
          title: 'Java',
          properties: ['openFile' as const],
          ...(process.platform === 'win32' ? { filters: [{ name: 'Java', extensions: ['exe'] }] } : {}),
        }
        const r = await (mainWindow ? dialog.showOpenDialog(mainWindow, opts) : dialog.showOpenDialog(opts))
        return r.canceled ? null : (r.filePaths[0] ?? null)
      },
      async pickGameDir() {
        const opts = { title: 'Папка игры', properties: ['openDirectory' as const, 'createDirectory' as const] }
        const r = await (mainWindow ? dialog.showOpenDialog(mainWindow, opts) : dialog.showOpenDialog(opts))
        return r.canceled ? null : (r.filePaths[0] ?? null)
      },
      async pickAddon() {
        const opts = { title: 'JAR', properties: ['openFile' as const], filters: [{ name: 'JAR', extensions: ['jar'] }] }
        const r = await (mainWindow ? dialog.showOpenDialog(mainWindow, opts) : dialog.showOpenDialog(opts))
        return r.canceled ? null : (r.filePaths[0] ?? null)
      },
      openPath,
    },
  })
  for (const channel of INVOKE_CHANNELS) {
    ipcMain.handle(channel, (event, payload: unknown) => {
      const url = event.senderFrame?.url ?? ''
      const fromMainFrame = mainWindow !== null && event.sender === mainWindow.webContents && event.senderFrame === event.sender.mainFrame
      if (!fromMainFrame || !isTrustedSender(url, { devUrl: rendererDevUrl, fileUrl: pathToFileURL(rendererFile).href })) {
        c.logger.warn('rejected an IPC call from an untrusted sender', { channel, url })
        return { ok: false, error: { code: 'INVALID_INPUT', message: 'Invalid request' } }
      }
      return handlers[channel](payload)
    })
  }
}

function wirePushes(c: Container, win: BrowserWindow): void {
  const send = (channel: string, value: unknown): void => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, value)
  }
  const onResume = () => send('app:resume', undefined)
  powerMonitor.on('resume', onResume)
  const unsubscribers = [
    () => powerMonitor.off('resume', onResume),
    c.controller.subscribe(createStatePusher((s) => send('game:state', s))),
    c.session.onChange((s) => send('session:changed', s)),
    c.servers.onChange((s) => send('servers:state', s)),
    c.friends.onChange((s) => send('friends:state', s)),
    c.external.onChange((s) => send('external:state', s)),
    c.missingMods.onChange((s) => send('missing:state', s)),
    ...(updateService ? [updateService.subscribe((s) => send('update:state', s))] : []),
  ]
  const batcher = createLogBatcher((lines) => send('game:log', lines))
  unsubscribers.push(c.diagnostics.onGameLine((_stream, line) => batcher.push(line)))
  win.on('closed', () => {
    batcher.flush()
    for (const off of unsubscribers) off()
  })
}

function openMainWindow(c: Container): void {
  const devUrl = rendererDevUrl
  const bounds = restoreBounds(c.settings.get().window, screen.getAllDisplays())
  const win = createMainWindow(preloadPath, devUrl ? { url: devUrl } : { file: rendererFile }, bounds)
  mainWindow = win
  if (c.settings.get().window.maximized) win.maximize()
  // A healthy start of a freshly installed version: the window loaded and the app stayed up for a few seconds.
  win.webContents.once('did-finish-load', () => setTimeout(() => void updateService?.confirmHealthy(), 4000))
  attachWindowPrefs(win, c.settings)
  attachCloseGuard(win, c.controller, (w, o) => dialog.showMessageBox(w, o))
  wirePushes(c, win)
  win.on('closed', () => {
    c.controller.cancelWake()
    c.session.accounts?.cancelSignIn()
    mainWindow = null
    if (process.platform === 'darwin') app.dock?.hide()
    // The hidden network window would keep `window-all-closed` from firing.
    app.quit()
  })
}

function revealMainWindow(): void {
  if (!container) return
  if (!mainWindow) openMainWindow(container)
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

const deepLinks = createDeepLinkHandler({
  ready: () => container !== null,
  reveal: revealMainWindow,
  log: (action) => container?.logger.info('deep link received', { action }),
  showSeedWorld: (link) => {
    seedWorldLink = link
    mainWindow?.webContents.send('world:link')
  },
  join: (link) => {
    joinLink = { link }
    mainWindow?.webContents.send('join:link')
  },
  friends: (code) => {
    const c = container
    if (!c) return
    mainWindow?.webContents.send('friends:open')
    if (code) void c.friends.addFriend(code).catch((e: unknown) => c.logger.warn('could not add the friend server from the link', { error: String(e) }))
  },
})

// Registered at module top level: macOS delivers the URL that launched the app before `ready`.
app.on('open-url', (event, url) => {
  event.preventDefault()
  deepLinks.onUrl(url)
})

function handleDeepLinkArgs(argv: string[]): boolean {
  const url = argv.find(parseDeepLink)
  if (!url) return false
  deepLinks.onUrl(url)
  return true
}

// The lock covers userData, including accounts.json, before any store or refresh client is created.
if (!app.requestSingleInstanceLock()) {
  // First layer of duplicate-launch prevention: the running instance handles it.
  app.quit()
} else {
  if (process.platform === 'win32') handleDeepLinkArgs(process.argv)
  app.on('second-instance', (_event, argv) => {
    if (!handleDeepLinkArgs(argv)) revealMainWindow()
  })
  app.on('will-quit', () => container?.playtime.checkpoint())
  app.on('window-all-closed', () => app.quit())
  // A downloaded update is installed when the launcher quits (no relaunch). One controlled path: pause the quit once, let the
  // handoff (marker written, helper started or failed) finish, then quit for real. Later before-quit events pass straight through.
  let quitHandled = false
  let quitPending = false
  // A running friends server is stopped with `stop` first so its world is saved.
  let serverStopping = false
  app.on('before-quit', (event) => {
    container?.controller.cancelWake()
    const friends = container?.friends
    if (!serverStopping && friends) {
      serverStopping = true
      event.preventDefault()
      container?.link.stop()
      void Promise.all([
        friends.shutdown(),
        container?.playtime.observersReady(),
      ]).finally(() => {
        netWindow.close()
        app.quit()
      })
      return
    }
    if (quitHandled || (!quitPending && !updateService?.canApplyOnQuit())) return
    event.preventDefault()
    if (quitPending) return
    quitPending = true
    void updateService?.applyOnQuit().finally(() => {
      quitHandled = true
      app.quit()
    })
  })
  app.on('activate', () => {
    if (!mainWindow && container) openMainWindow(container)
  })
  void app.whenReady().then(async () => {
    const store = createElectronStore()
    const c = buildContainer(store)
    powerMonitor.on('suspend', () => c.playtime.suspend())
    powerMonitor.on('resume', () => c.playtime.resume())
    await c.session.accounts?.restoreAccountKeys().catch(() => c.logger.warn('could not migrate saved accounts'))
    const adopted = await c.controller.adoptRunning()
    container = c
    updateService = new UpdateService({
      enabled: app.isPackaged,
      currentVersion: app.getVersion(),
      ...(import.meta.env.MODE !== 'e2e' && {
        reportCheck: (version: string, signal: AbortSignal) => reportUpdateCheck(store, process.platform, version, signal),
      }),
      feedUrl: resolveFeedUrl(process.env),
      ...(e2e.updatePublicKey ? { publicKey: e2e.updatePublicKey } : {}),
      downloadPageUrl: DOWNLOAD_PAGE_URL,
      ...(process.platform === 'darwin' || process.platform === 'win32'
        ? { releaseHistory: new ReleaseNotesHistory(store, app.getVersion(), parseReleaseNotes(changelog)) }
        : {}),
      updater:
        process.platform === 'darwin'
          ? new MacZipUpdater({
              execPath: process.execPath,
              userDataDir: app.getPath('userData'),
              currentVersion: app.getVersion(),
              arch: process.arch,
              pid: process.pid,
              scriptSource: join(process.resourcesPath, 'mac-apply-update.sh'),
              // The game folder may be anywhere the player chose: never let the app bundle overlap it.
              protectedDirs: () => [c.settings.get().gameDir],
              logger: c.logger,
            })
          : process.platform === 'win32'
            ? new WindowsNsisUpdater({
                execPath: process.execPath,
                userDataDir: app.getPath('userData'),
                currentVersion: app.getVersion(),
                protectedDirs: () => {
                  const { gameDir, java } = c.settings.get()
                  return java.mode === 'custom' ? [gameDir, java.path] : [gameDir]
                },
                logger: c.logger,
              })
            : manualUpdater,
      gameKind: () => {
        if (c.servers.state().join?.kind === 'waking') return 'waking'
        const state = c.controller.state()
        return state.kind === 'checking' && state.thenPlay ? 'launching' : state.kind
      },
      quit: () => app.quit(),
      logger: c.logger,
    })
    c.controller.subscribe(() => updateService?.notifyGameState())
    let waking = false
    c.servers.onChange((state) => {
      const next = state.join?.kind === 'waking'
      if (next === waking) return
      waking = next
      updateService?.notifyGameState()
    })
    wireE2e(updateService)
    registerIpc(c, updateService)
    openMainWindow(container)
    deepLinks.onReady()
    void updateService.start()
    void c.servers.refresh()
    void c.external.sync()
    // Whether or not a server runs: the site shows this computer's servers while the launcher is open.
    c.link.start()
    if (!adopted) void c.controller.refresh().catch(() => undefined)
  })
}
