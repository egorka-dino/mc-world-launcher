import type { Logger } from '@core/ports'
import type { GameState } from '@shared/lifecycle'
import type { ReleaseNote, UpdateController, UpdateState, WhatsNew } from '@shared/update'
import { fetchFeed, isNewer } from './feed'
import { fetchSignedManifest } from './manifest'
import type { Feed, FeedFile, UpdatePlatform } from './feed'
import { fetchReleaseNotes, notesBetween } from './releaseNotes'
import type { ReleaseNotesHistory } from './releaseNotes'

/** The release the updater should install: the platform file of a newer feed. */
export interface UpdateEntry extends FeedFile {
  version: string
  sha256?: string
}

/** The installed copy can no longer replace itself (permissions changed, the app was moved): offer the manual path instead. */
export class UpdateBlockedError extends Error {}

/** Platform half of the update: how a downloaded release is verified, staged and swapped in. */
export interface PlatformUpdater {
  platform?: UpdatePlatform
  /** Can this installation replace itself? When false the service offers the manual path. */
  canUpdateInPlace(): Promise<boolean> | boolean
  /** The file of the feed this platform installs (e.g. the zip on macOS); undefined = none, treat as manual. */
  pickFile(feed: Feed): FeedFile | undefined
  /** Download to a staging area and verify it. Throws on any failure (the staging area is cleaned by the updater). */
  download(entry: UpdateEntry, onProgress: (percent: number) => void, signal: AbortSignal): Promise<void>
  /** Hand over to the swap script and return; the caller quits right after. Throws when it cannot start. */
  apply(opts: { relaunch: boolean }): Promise<void>
  /**
   * After a start: finish the previous update (clean up, log) and say whether it failed. `failed.attempts` counts the
   * times this version was rolled back.
   */
  startup(): Promise<{ failed?: { version: string; attempts: number }; previousVersion?: string; justInstalled?: boolean }>
  /** The window of the running version has loaded and stayed up: a just-installed version confirms its healthy start. */
  confirmHealthy?(): Promise<void>
}

export interface UpdateServiceDeps {
  /** `app.isPackaged`: nothing runs in development. */
  enabled: boolean
  currentVersion: string
  feedUrl: string
  downloadPageUrl: string
  fetch?: typeof fetch
  reportCheck?: (version: string, signal: AbortSignal) => Promise<void>
  /** Override of the embedded signing key (tests only). */
  publicKey?: string
  updater: PlatformUpdater
  releaseHistory?: ReleaseNotesHistory
  /** Kind of the game controller state, to decide whether restarting now is fine. */
  gameKind: () => GameState['kind'] | 'waking'
  quit: () => void
  logger: Logger
  firstCheckDelayMs?: number
  intervalMs?: number
}

export const FIRST_CHECK_DELAY_MS = 15_000
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
/** An update is never installed while the game is being downloaded or started/stopped; a running game is fine. */
const BLOCKING_KINDS = ['installing', 'launching', 'stopping', 'waking']
const MAX_AUTO_ATTEMPTS = 2

export class UpdateService implements UpdateController {
  private current: UpdateState = { kind: 'idle' }
  private readonly listeners = new Set<(s: UpdateState) => void>()
  private readonly abort = new AbortController()
  private first: ReturnType<typeof setTimeout> | undefined
  private every: ReturnType<typeof setInterval> | undefined
  private running = false
  private reportedThisCycle = false
  private readyVersion: string | undefined
  private applying = false
  private failed: { version: string; attempts: number } | undefined
  private started: Promise<void> | undefined

  constructor(private readonly d: UpdateServiceDeps) {}

  state(): UpdateState {
    return this.current
  }

  subscribe(cb: (s: UpdateState) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  /** Schedule the first check and the periodic ones. Does nothing when not enabled (development). */
  start(): Promise<void> {
    return this.started ??= this.initialize()
  }

  private async initialize(): Promise<void> {
    if (!this.d.enabled) return
    let previousVersion: string | undefined
    let justInstalled = false
    try {
      const { failed, previousVersion: previous, justInstalled: installed } = await this.d.updater.startup()
      previousVersion = previous
      justInstalled = installed === true
      this.failed = failed
      if (failed) {
        this.d.logger.warn('the previous update did not finish', { version: failed.version, attempts: failed.attempts })
        this.set({ kind: 'error', code: 'UPDATE_APPLY_FAILED' })
      }
    } catch (e) {
      this.d.logger.warn('update startup check failed', { error: String(e) })
    }
    try {
      this.d.releaseHistory?.recordStart(previousVersion, justInstalled)
    } catch (e) {
      this.d.logger.warn('could not save the launcher release history', { error: String(e) })
    }
    this.first = setTimeout(() => void this.run(false), this.d.firstCheckDelayMs ?? FIRST_CHECK_DELAY_MS)
    this.every = setInterval(() => {
      this.reportedThisCycle = false
      void this.run(false)
    }, this.d.intervalMs ?? CHECK_INTERVAL_MS)
  }

  dispose(): void {
    clearTimeout(this.first)
    clearInterval(this.every)
    this.abort.abort()
    this.listeners.clear()
  }

  /** Forced check (the Settings button). */
  async check(): Promise<void> {
    if (!this.d.enabled) return
    await this.run(true)
  }

  /** The game controller changed: a ready update may become (un)installable. */
  notifyGameState(): void {
    if (this.current.kind === 'ready') this.set({ ...this.current, canApplyNow: this.canApplyNow() })
  }

  hasReady(): boolean {
    return this.readyVersion !== undefined && !this.applying
  }

  canApplyOnQuit(): boolean {
    return this.hasReady() && !(this.current.kind === 'ready' && this.current.notes?.length)
  }

  async whatsNew(): Promise<WhatsNew | null> {
    if (!this.d.enabled || !this.d.releaseHistory) return null
    await this.start()
    return this.d.releaseHistory.unread()
  }

  async dismissWhatsNew(): Promise<void> {
    if (!this.d.enabled || !this.d.releaseHistory) return
    await this.start()
    this.d.releaseHistory.dismiss()
  }

  /** Restart and update. */
  async apply(): Promise<void> {
    await this.applyNow(true)
  }

  /** Quit path: install the downloaded update without relaunching. Never throws. */
  async applyOnQuit(): Promise<void> {
    if (!this.canApplyOnQuit()) return
    try {
      await this.applyNow(false)
    } catch {
      // logged by applyNow; quitting must not be blocked
    }
  }

  private async applyNow(relaunch: boolean): Promise<void> {
    if (this.readyVersion === undefined || this.applying) throw new Error('no update is ready')
    // The button state can be stale and Play/Quit can race with this call: ask the controller again, here, in main.
    if (!this.canApplyNow()) throw new Error('the game is busy; the update waits')
    const version = this.readyVersion
    // From here until the process exits, the window accepts no new game transitions (see `isApplying`).
    this.applying = true
    try {
      await this.d.updater.apply({ relaunch })
    } catch (e) {
      this.applying = false
      this.readyVersion = undefined
      if (e instanceof UpdateBlockedError) {
        // Permissions or the location changed since the check: keep the old version usable and offer the manual download.
        this.d.logger.warn('the update cannot be installed in place any more; offering the manual download', { error: e.message })
        const notes = this.current.kind === 'ready' ? this.current.notes : undefined
        this.set({ kind: 'manual', version, url: this.d.downloadPageUrl, ...(notes ? { notes } : {}) })
        throw e
      }
      this.d.logger.error('could not start the update', { error: String(e) })
      this.set({ kind: 'error', code: 'UPDATE_APPLY_FAILED' })
      throw e
    }
    this.d.logger.info('update handed over to the installer', { version, relaunch })
    if (relaunch) this.d.quit()
  }

  /** True from the start of an apply until the process exits: the main process refuses Play/Install/Retry meanwhile. */
  isApplying(): boolean {
    return this.applying
  }

  /** The just-installed version reports a healthy start (never throws). */
  async confirmHealthy(): Promise<void> {
    if (!this.d.enabled) return
    try {
      await this.start()
      await this.d.updater.confirmHealthy?.()
    } catch (e) {
      this.d.logger.warn('could not confirm the healthy start of the update', { error: String(e) })
    }
  }

  private canApplyNow(): boolean {
    return !BLOCKING_KINDS.includes(this.d.gameKind())
  }

  private set(next: UpdateState): void {
    this.current = next
    for (const cb of [...this.listeners]) cb(next)
  }

  private async run(forced: boolean): Promise<void> {
    if (this.running || this.applying || this.current.kind === 'ready') return
    this.running = true
    this.set({ kind: 'checking' })
    if (this.d.reportCheck && !this.reportedThisCycle) {
      this.reportedThisCycle = true
      void this.reportCheck()
    }
    let feed: Feed
    try {
      feed = await fetchFeed(this.d.feedUrl, this.d.fetch, this.d.updater.platform)
    } catch (e) {
      this.running = false
      this.d.logger.warn('update check failed', { error: e instanceof Error ? e.message : String(e) })
      this.set({ kind: 'error', code: 'UPDATE_CHECK_FAILED' })
      return
    }
    try {
      await this.handle(feed, forced)
    } finally {
      this.running = false
    }
  }

  private async reportCheck(): Promise<void> {
    try {
      await this.d.reportCheck?.(this.d.currentVersion, this.abort.signal)
    } catch {
      // Best effort: neither a failed report nor a pending one affects the update.
    }
  }

  private async handle(feed: Feed, forced: boolean): Promise<void> {
    if (!isNewer(feed.version, this.d.currentVersion)) {
      this.d.logger.info('launcher is up to date', { current: this.d.currentVersion, latest: feed.version })
      this.set({ kind: 'idle' })
      return
    }
    const manual = { kind: 'manual' as const, version: feed.version, url: this.d.downloadPageUrl }
    const file = this.d.updater.pickFile(feed)
    const inPlace = !!file && await this.d.updater.canUpdateInPlace()
    if (!inPlace) {
      this.d.logger.info('a newer version exists; this install cannot update itself', { version: feed.version })
    }
    if (!file || (!inPlace && this.d.updater.platform !== 'mac')) {
      this.set(manual)
      return
    }
    if (inPlace && !forced && this.failed?.version === feed.version && this.failed.attempts >= MAX_AUTO_ATTEMPTS) {
      // Rolled back twice: stop retrying by itself until the player asks.
      this.set({ kind: 'error', code: 'UPDATE_APPLY_FAILED' })
      return
    }
    // The feed alone is not trusted: a manifest signed with the release key must describe this exact file before anything is downloaded.
    let entry: UpdateEntry
    let notesSha256: string | undefined
    try {
      const m = await fetchSignedManifest(this.d.feedUrl, feed, file, {
        ...(this.d.fetch ? { fetch: this.d.fetch } : {}),
        ...(this.d.publicKey ? { publicKey: this.d.publicKey } : {}),
        ...(this.d.updater.platform ? { platform: this.d.updater.platform } : {}),
      })
      notesSha256 = m.notesSha256
      entry = { url: file.url, sha512: m.sha512, size: m.size, version: m.version, ...(m.sha256 ? { sha256: m.sha256 } : {}) }
    } catch (e) {
      this.d.logger.warn('update refused: the signed manifest is missing or invalid', { version: feed.version, error: e instanceof Error ? e.message : String(e) })
      this.set(inPlace ? { kind: 'error', code: 'UPDATE_CHECK_FAILED' } : manual)
      return
    }
    let notes: ReleaseNote[] = []
    if (notesSha256 && (this.d.updater.platform === 'mac' || this.d.updater.platform === 'windows')) {
      try {
        const releases = await fetchReleaseNotes(this.d.feedUrl, notesSha256, this.d.fetch)
        notes = notesBetween(releases, this.d.currentVersion, feed.version)
      } catch (e) {
        this.d.logger.warn('could not read the release notes', { error: String(e) })
      }
    }
    const changes = notes.length ? { notes } : {}
    if (!inPlace) {
      this.set({ ...manual, ...changes })
      return
    }
    this.set({ kind: 'downloading', version: feed.version, percent: 0 })
    let last = -1
    try {
      await this.d.updater.download(
        entry,
        (percent) => {
          const p = Math.max(0, Math.min(100, Math.floor(percent)))
          if (p !== last) {
            last = p
            this.set({ kind: 'downloading', version: feed.version, percent: p })
          }
        },
        this.abort.signal,
      )
    } catch (e) {
      if (this.abort.signal.aborted) return
      this.d.logger.warn('update download failed', { version: feed.version, error: e instanceof Error ? e.message : String(e) })
      this.set({ kind: 'error', code: 'UPDATE_DOWNLOAD_FAILED' })
      return
    }
    this.readyVersion = feed.version
    this.d.logger.info('update downloaded and verified', { version: feed.version })
    this.set({ kind: 'ready', version: feed.version, canApplyNow: this.canApplyNow(), ...changes })
  }
}
