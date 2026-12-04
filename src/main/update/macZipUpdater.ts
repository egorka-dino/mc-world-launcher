import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, constants, copyFile, mkdir, readFile, readdir, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import semver from 'semver'
import type { Logger } from '@core/ports'
import type { Feed, FeedFile } from './feed'
import { stripQuery } from './feed'
import { safeFetch } from './net'
import type { PlatformUpdater, UpdateEntry } from './UpdateService'
import { UpdateBlockedError } from './UpdateService'

export const BUNDLE_ID = 'fun.egorka.mcworld.launcher'

/** Hard limits: the announced size is signed, but a bad feed must not fill the disk before that is checked. */
export const MAX_ZIP_BYTES = 1024 * 1024 * 1024
export const MAX_EXTRACTED_BYTES = 4 * 1024 * 1024 * 1024
export const MAX_ZIP_ENTRIES = 100_000
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000

const execFileP = promisify(execFile)
export type Exec = (file: string, args: string[]) => Promise<{ stdout: string }>
const defaultExec: Exec = (file, args) => execFileP(file, args, { maxBuffer: 8 * 1024 * 1024 })

export interface MacUpdaterDeps {
  /** `process.execPath`: inside the running bundle. */
  execPath: string
  userDataDir: string
  currentVersion: string
  /** Node's `process.arch` of the running app. */
  arch: string
  pid: number
  /** `mac-apply-update.sh` as shipped in Resources. */
  scriptSource: string
  /** Folders the app bundle may never overlap (settings, game, ...). The updates folder inside userData is always included. */
  protectedDirs?: () => string[]
  logger: Logger
  fetch?: typeof fetch
  exec?: Exec
  /** Delete a folder tree. Default: `/bin/rm -rf` as a child process (see `removeTree`). */
  remove?: (path: string) => Promise<void>
  access?: (path: string, mode: number) => Promise<void>
  /** Canonical path (symlinks resolved). Default: `fs.realpath`. */
  realpath?: (path: string) => Promise<string>
  /** Starts the helper and resolves once it is running; rejects when it cannot start. */
  spawnDetached?: (file: string, args: string[]) => Promise<void>
}

/**
 * The `.app` that contains the executable, taken from the structure `<bundle>.app/Contents/MacOS/<executable>` of the
 * canonical path. Anything else (an outer `Archive.app` folder, a path with `..`) is not a bundle.
 */
export function bundleOf(execPath: string): string | undefined {
  if (/\/\.\.?(\/|$)|\/\//.test(execPath)) return undefined
  const m = /^(\/.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)
  return m?.[1]
}

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)

/** Why this copy cannot replace itself, or undefined when it can. Pure apart from the injected `canWrite`. */
export async function inPlaceBlocker(
  bundle: string | undefined,
  canWrite: (path: string) => Promise<boolean>,
  protectedDirs: string[] = [],
): Promise<string | undefined> {
  if (!bundle) return 'not running from an app bundle'
  if (bundle.includes('/AppTranslocation/')) return 'running from a translocated copy (move the app out of Downloads first)'
  if (bundle.startsWith('/Volumes/')) return 'running from a mounted disk image or volume'
  for (const dir of protectedDirs) {
    if (inside(bundle, dir) || inside(dir, bundle)) return `the app bundle overlaps a folder that must not be replaced (${dir})`
  }
  if (!(await canWrite(bundle))) return 'the app bundle is not writable'
  if (!(await canWrite(dirname(bundle)))) return 'the folder containing the app is not writable'
  return undefined
}

/**
 * Removes a folder tree with the system `rm`. Not `fs.rm`: inside Electron `fs` treats `*.asar` files as folders, so deleting
 * an app bundle (which contains `app.asar`) fails half-way with ENOTEMPTY (seen in the first real update test).
 */
export const removeTree = (path: string): Promise<void> => execFileP('/bin/rm', ['-rf', path]).then(() => undefined)

const archName = (nodeArch: string): string => (nodeArch === 'arm64' ? 'arm64' : 'x86_64')

function spawnHelper(file: string, args: string[]): Promise<void> {
  return new Promise<void>((resolveSpawn, reject) => {
    // A small fixed environment: the helper must not inherit DYLD_* or a PATH that shadows system tools.
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env['HOME'] ?? '', LANG: 'en_US.UTF-8' }
    const child = spawn(file, args, { detached: true, stdio: 'ignore', env })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolveSpawn()
    })
  })
}

interface Marker {
  pending?: { txid: string; from: string; to: string; bundle: string }
  failed?: { version: string; attempts: number }
}

type Outcome = 'none' | 'busy' | 'rolled-back' | 'installed' | 'stuck' | 'confirmed'

export class MacZipUpdater implements PlatformUpdater {
  private staged: { version: string; app: string } | undefined
  private readonly exec: Exec
  private readonly rm: (path: string) => Promise<void>
  private readonly updatesDir: string

  constructor(private readonly d: MacUpdaterDeps) {
    this.exec = d.exec ?? defaultExec
    this.rm = d.remove ?? removeTree
    this.updatesDir = join(d.userDataDir, 'updates')
  }

  private get markerFile(): string {
    return join(this.updatesDir, 'state.json')
  }
  private get lockDir(): string {
    return join(this.updatesDir, 'lock')
  }
  private get logFile(): string {
    return join(this.d.userDataDir, 'logs', 'update.log')
  }

  // --- can this install replace itself? ------------------------------------------------------------------------------------

  private async canWrite(p: string): Promise<boolean> {
    try {
      await (this.d.access ?? access)(p, constants.W_OK)
      return true
    } catch {
      return false
    }
  }

  private async plist(bundle: string, key: string): Promise<string> {
    return (await this.exec('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(bundle, 'Contents', 'Info.plist')])).stdout.trim()
  }

  /** The bundle this process runs from, or the reason it cannot be replaced. Checked at the check, again before the handoff, and by the helper. */
  private async installTarget(): Promise<{ bundle: string } | { reason: string }> {
    let canonical: string
    try {
      canonical = await (this.d.realpath ?? realpath)(this.d.execPath)
    } catch {
      return { reason: 'the executable path cannot be resolved' }
    }
    const bundle = bundleOf(canonical)
    const reason = await inPlaceBlocker(bundle, (p) => this.canWrite(p), [this.updatesDir, this.d.userDataDir, ...(this.d.protectedDirs?.() ?? [])])
    if (reason || !bundle) return { reason: reason ?? 'not running from an app bundle' }
    try {
      const id = await this.plist(bundle, 'CFBundleIdentifier')
      const exe = await this.plist(bundle, 'CFBundleExecutable')
      if (id !== BUNDLE_ID) return { reason: `the bundle containing this executable is not the launcher (${id})` }
      if (canonical !== join(bundle, 'Contents', 'MacOS', exe)) return { reason: 'the running executable is not the bundle executable' }
    } catch {
      return { reason: 'the bundle has no readable Info.plist' }
    }
    return { bundle }
  }

  async canUpdateInPlace(): Promise<boolean> {
    const t = await this.installTarget()
    if ('reason' in t) this.d.logger.info('this install cannot update itself', { reason: t.reason })
    return !('reason' in t)
  }

  pickFile(feed: Feed): FeedFile | undefined {
    return feed.files.find((f) => new URL(f.url).pathname.toLowerCase().endsWith('.zip'))
  }

  // --- download, extract, verify ---------------------------------------------------------------------------------------------

  async download(entry: UpdateEntry, onProgress: (percent: number) => void, signal: AbortSignal): Promise<void> {
    if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > MAX_ZIP_BYTES) throw new Error(`the announced update size is not acceptable (${entry.size})`)
    await this.dropAbandonedDownloads(entry.version)
    const dir = join(this.updatesDir, entry.version)
    await this.rm(dir)
    await mkdir(dir, { recursive: true })
    try {
      const zip = join(dir, 'update.zip')
      await this.fetchTo(entry, zip, onProgress, signal)
      await this.checkArchive(zip)
      const extracted = join(dir, 'extracted')
      await mkdir(extracted)
      await this.exec('/usr/bin/ditto', ['-x', '-k', zip, extracted])
      const appPath = await this.locateApp(extracted)
      await this.checkExtracted(extracted)
      await this.verifyBundle(appPath, entry.version)
      this.staged = { version: entry.version, app: appPath }
      this.d.logger.info('update verified', { version: entry.version })
    } catch (e) {
      this.staged = undefined
      await this.rm(dir).catch(() => undefined)
      throw e
    }
  }

  /** Older or other staged downloads are leftovers (a newer release replaced them): delete them, except the one a transaction still needs. */
  private async dropAbandonedDownloads(keep: string): Promise<void> {
    const pending = (await this.readMarker()).pending?.to
    let names: string[]
    try {
      names = await readdir(this.updatesDir)
    } catch {
      return
    }
    for (const name of names) {
      if (name !== keep && name !== pending && semver.valid(name)) await this.rm(join(this.updatesDir, name)).catch(() => undefined)
    }
  }

  private async fetchTo(entry: UpdateEntry, file: string, onProgress: (p: number) => void, signal: AbortSignal): Promise<void> {
    this.d.logger.info('downloading update', { version: entry.version, url: stripQuery(entry.url), size: entry.size })
    const res = await safeFetch(entry.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]) }, this.d.fetch)
    if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`)
    const declared = Number(res.headers.get('content-length') ?? '0')
    if (declared > entry.size) throw new Error('the download is larger than announced')
    const hash = createHash('sha512')
    let received = 0
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length
        if (received > entry.size) return cb(new Error('the download is larger than announced'))
        hash.update(chunk)
        onProgress((received / entry.size) * 100)
        cb(null, chunk)
      },
    })
    try {
      // pipeline closes both ends on any error (disk full included) and rejects instead of crashing main with an unhandled 'error'
      await pipeline(Readable.fromWeb(res.body as never), meter, createWriteStream(file), { signal })
    } catch (e) {
      await rm(file, { force: true }).catch(() => undefined)
      throw e
    }
    if (received !== entry.size) throw new Error(`size mismatch: got ${received}, expected ${entry.size}`)
    if (hash.digest('base64') !== entry.sha512) throw new Error('SHA-512 mismatch')
  }

  /** Cheap look inside the (already authentic) zip before extracting: how many entries and how large they become. */
  private async checkArchive(zip: string): Promise<void> {
    const out = (await this.exec('/usr/bin/zipinfo', ['-t', zip])).stdout
    const m = /(\d+) files?, (\d+) bytes uncompressed/.exec(out)
    if (!m) throw new Error('the update archive cannot be inspected')
    if (Number(m[1]) > MAX_ZIP_ENTRIES) throw new Error('the update archive has too many entries')
    if (Number(m[2]) > MAX_EXTRACTED_BYTES) throw new Error('the update archive is too large when extracted')
  }

  private async locateApp(extracted: string): Promise<string> {
    const names = (await readdir(extracted)).filter((n) => n !== '__MACOSX' && n !== '.DS_Store')
    const apps = names.filter((n) => n.endsWith('.app'))
    if (apps.length !== 1 || names.length !== 1) throw new Error('the update archive must contain exactly one app')
    return join(extracted, apps[0]!)
  }

  /** After extraction: no device files or pipes, no link that leaves the folder, total size within the limit. */
  private async checkExtracted(root: string): Promise<void> {
    const special = (await this.exec('/usr/bin/find', [root, '(', '-type', 'b', '-o', '-type', 'c', '-o', '-type', 'p', '-o', '-type', 's', ')', '-print', '-quit'])).stdout.trim()
    if (special) throw new Error('the update archive contains a special file')
    const links = (await this.exec('/usr/bin/find', [root, '-type', 'l', '-print0'])).stdout.split('\0').filter(Boolean)
    for (const link of links) {
      const target = await readlink(link)
      const resolved = resolve(dirname(link), target)
      if (target.startsWith('/') || !inside(resolved, root)) throw new Error('the update archive contains a link that points outside of it')
    }
    const kib = Number((await this.exec('/usr/bin/du', ['-sk', root])).stdout.trim().split(/\s+/)[0])
    if (!Number.isFinite(kib) || kib * 1024 > MAX_EXTRACTED_BYTES) throw new Error('the extracted update is too large')
  }

  /** The extracted bundle must be this app, the announced version, validly signed and contain our architecture. */
  private async verifyBundle(app: string, version: string): Promise<void> {
    await this.exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    const id = await this.plist(app, 'CFBundleIdentifier')
    if (id !== BUNDLE_ID) throw new Error(`unexpected bundle id ${id}`)
    const v = await this.plist(app, 'CFBundleShortVersionString')
    if (v !== version) throw new Error(`unexpected version ${v}, expected ${version}`)
    const exe = await this.plist(app, 'CFBundleExecutable')
    const archs = (await this.exec('/usr/bin/lipo', ['-archs', join(app, 'Contents', 'MacOS', exe)])).stdout.trim().split(/\s+/)
    if (!archs.includes(archName(this.d.arch))) throw new Error(`the new app has no ${archName(this.d.arch)} code (${archs.join(', ')})`)
  }

  // --- handoff ---------------------------------------------------------------------------------------------------------------

  async apply(opts: { relaunch: boolean }): Promise<void> {
    const staged = this.staged
    if (!staged) throw new Error('nothing is staged')
    // Conditions may have changed since the check (permissions, a moved app). Re-check now; the helper checks once more.
    const target = await this.installTarget()
    if ('reason' in target) {
      this.d.logger.warn('the update cannot be installed any more', { reason: target.reason })
      throw new UpdateBlockedError(target.reason)
    }
    try {
      await stat(staged.app)
      await this.verifyBundle(staged.app, staged.version)
    } catch (e) {
      this.staged = undefined
      throw new Error(`the staged update is no longer valid: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
    }
    await mkdir(this.updatesDir, { recursive: true })
    if (!(await this.acquireLock())) throw new Error('another update is in progress')
    const txid = randomUUID()
    const previousMarker = await this.readMarker()
    try {
      const script = join(this.updatesDir, 'apply.sh')
      await copyFile(this.d.scriptSource, script)
      await this.writeMarker({ ...previousMarker, pending: { txid, from: this.d.currentVersion, to: staged.version, bundle: target.bundle } })
      const args = [
        script, 'apply', txid, String(this.d.pid), target.bundle, staged.app, this.updatesDir, this.logFile, opts.relaunch ? '1' : '0', '1', BUNDLE_ID, staged.version,
        this.d.userDataDir, ...(this.d.protectedDirs?.() ?? []),
      ]
      this.d.logger.info('starting the update script', { from: this.d.currentVersion, to: staged.version, relaunch: opts.relaunch, txid })
      await (this.d.spawnDetached ?? spawnHelper)('/bin/sh', args)
    } catch (e) {
      await this.writeMarker(previousMarker).catch(() => undefined)
      await this.releaseLock()
      throw e
    }
    // The lock stays with this process; the helper takes it over once this process has exited.
  }

  /** mkdir-based lock holding our pid. A lock whose owner is gone is stale and taken over. */
  private async acquireLock(): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await mkdir(this.lockDir)
        await writeFile(join(this.lockDir, 'pid'), `${this.d.pid}\n`)
        return true
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        const owner = Number((await readFile(join(this.lockDir, 'pid'), 'utf8').catch(() => '')).trim())
        if (owner && owner !== this.d.pid && this.alive(owner)) return false
        await this.rm(this.lockDir)
      }
    }
    return false
  }

  private alive(pid: number): boolean {
    try {
      process.kill(pid, 0)
      return true
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM'
    }
  }

  private async releaseLock(): Promise<void> {
    const owner = Number((await readFile(join(this.lockDir, 'pid'), 'utf8').catch(() => '')).trim())
    if (owner === this.d.pid) await this.rm(this.lockDir).catch(() => undefined)
  }

  // --- after a start -------------------------------------------------------------------------------------------------------

  private async helper(command: 'recover' | 'finalize', ...extra: string[]): Promise<Outcome> {
    try {
      const { stdout } = await this.exec('/bin/sh', [this.d.scriptSource, command, this.updatesDir, this.logFile, ...extra])
      const m = /^outcome=(\S+)$/m.exec(stdout)
      return (m?.[1] as Outcome | undefined) ?? 'stuck'
    } catch (e) {
      this.d.logger.warn(`update ${command} failed`, { error: String(e) })
      return 'stuck'
    }
  }

  async startup(): Promise<{ failed?: { version: string; attempts: number } }> {
    const marker = await this.readMarker()
    let changed = false
    let cleanup: string[] = []
    if (marker.pending && marker.pending.to === this.d.currentVersion && (await this.isInstalledCopy(marker.pending.bundle))) {
      // The copy the transaction installed is running: tell the waiting helper which pid to watch (and, if it never confirms, to stop).
      await writeFile(join(this.updatesDir, `started-${marker.pending.txid}`), `${this.d.pid}\n`).catch(() => undefined)
    }
    // The helper's journal decides what happened to the files; the version that happens to run is only a witness.
    const outcome = await this.helper('recover')
    if (outcome === 'busy') {
      this.d.logger.info('an update is being installed by another process; leaving everything as it is')
      return marker.failed ? { failed: marker.failed } : {}
    }
    if (marker.pending) {
      const { from, to, bundle } = marker.pending
      if (outcome === 'installed' && this.d.currentVersion === to) {
        // The new version is running: stay pending until it has proven healthy (confirmHealthy).
        this.d.logger.info('the new version started; waiting for the healthy-start confirmation', { bundle })
        return marker.failed ? { failed: marker.failed } : {}
      }
      if (outcome === 'installed') {
        // Installed, but this is not the installed copy: another copy sharing the data folder. Touch nothing.
        return marker.failed ? { failed: marker.failed } : {}
      }
      if (this.d.currentVersion === to && outcome === 'none') {
        this.d.logger.info(`update applied ${from} → ${to}`)
        await this.log(`update applied ${from} → ${to}`)
        delete marker.failed
      } else {
        const attempts = (marker.failed?.version === to ? marker.failed.attempts : 0) + 1
        marker.failed = { version: to, attempts }
        const how = outcome === 'stuck' ? 'could not be undone cleanly (see the log)' : 'did not take effect (rolled back)'
        this.d.logger.warn(`update ${from} → ${to} ${how}; attempt ${attempts}`)
        await this.log(`still on ${this.d.currentVersion}: update to ${to} ${how} (attempt ${attempts})`)
      }
      delete marker.pending
      changed = true
      // Best effort and after the marker is saved below: leftovers must not make the next start think it is still pending.
      cleanup = [join(this.updatesDir, to)]
    }
    // A failure only matters while the running version is still older than the one that failed.
    if (marker.failed && !semver.gt(marker.failed.version, this.d.currentVersion)) {
      delete marker.failed
      changed = true
    }
    if (changed) await this.writeMarker(marker)
    for (const path of cleanup) {
      try {
        await this.rm(path)
      } catch (e) {
        this.d.logger.warn('could not delete update leftovers', { error: String(e) })
      }
    }
    return marker.failed ? { failed: marker.failed } : {}
  }

  /**
   * Called when the window of the running version has loaded and stayed up: this is the "healthy start". Only the copy the
   * transaction installed may confirm it. The helper (or this call) then deletes the backup.
   */
  async confirmHealthy(): Promise<void> {
    const marker = await this.readMarker()
    const p = marker.pending
    if (!p || p.to !== this.d.currentVersion) return
    if (!(await this.isInstalledCopy(p.bundle))) return
    await writeFile(join(this.updatesDir, `confirmed-${p.txid}`), '')
    const outcome = await this.helper('finalize', p.txid)
    if (outcome === 'stuck') return
    this.d.logger.info('the new version confirmed a healthy start', { outcome })
    await this.log(`update applied ${p.from} → ${p.to} (healthy start confirmed)`)
    delete marker.pending
    delete marker.failed
    await this.writeMarker(marker)
    await this.rm(join(this.updatesDir, p.to)).catch(() => undefined)
  }

  /** Is this process running from the bundle a transaction installed? (Another copy sharing the data folder must not confirm it.) */
  private async isInstalledCopy(bundle: string): Promise<boolean> {
    try {
      return bundleOf(await (this.d.realpath ?? realpath)(this.d.execPath)) === bundle
    } catch {
      return false
    }
  }

  private async readMarker(): Promise<Marker> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.markerFile, 'utf8'))
      return typeof raw === 'object' && raw !== null ? (raw as Marker) : {}
    } catch {
      return {}
    }
  }

  /** Atomic: a crash leaves the old file or the new one, never half of it. */
  private async writeMarker(m: Marker): Promise<void> {
    await mkdir(this.updatesDir, { recursive: true })
    const tmp = `${this.markerFile}.tmp`
    await writeFile(tmp, JSON.stringify(m))
    await rename(tmp, this.markerFile)
  }

  private async log(line: string): Promise<void> {
    try {
      await mkdir(dirname(this.logFile), { recursive: true })
      await writeFile(this.logFile, `${new Date().toISOString()} ${line}\n`, { flag: 'a' })
    } catch {
      // the launcher log has it too
    }
  }
}
