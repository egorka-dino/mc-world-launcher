import { execFile } from 'node:child_process'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, constants, copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import semver from 'semver'
import type { Logger } from '@core/ports'
import type { Feed, FeedFile } from './feed'
import { stripQuery } from './feed'
import type { PlatformUpdater, UpdateEntry } from './UpdateService'

export const BUNDLE_ID = 'fun.egorka.mcworld.launcher'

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
  logger: Logger
  fetch?: typeof fetch
  exec?: Exec
  /** Delete a folder tree. Default: `/bin/rm -rf` as a child process (see `removeTree`). */
  remove?: (path: string) => Promise<void>
  access?: (path: string, mode: number) => Promise<void>
  spawnDetached?: (file: string, args: string[]) => void
}

/** The `.app` that contains the executable, or undefined when the path is not inside a bundle. */
export function bundleOf(execPath: string): string | undefined {
  const m = /^(.*?\.app)(?:\/|$)/.exec(execPath)
  return m?.[1]
}

/** Why this copy cannot replace itself, or undefined when it can. Pure apart from the injected `access`. */
export async function inPlaceBlocker(bundle: string | undefined, canWrite: (path: string) => Promise<boolean>): Promise<string | undefined> {
  if (!bundle) return 'not running from an app bundle'
  if (bundle.includes('/AppTranslocation/')) return 'running from a translocated copy (move the app out of Downloads first)'
  if (bundle.startsWith('/Volumes/')) return 'running from a mounted disk image or volume'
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

interface Marker {
  pending?: { from: string; to: string }
  failed?: { version: string; attempts: number }
}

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
  private get logFile(): string {
    return join(this.d.userDataDir, 'logs', 'update.log')
  }

  async canUpdateInPlace(): Promise<boolean> {
    const canWrite = async (p: string): Promise<boolean> => {
      try {
        await (this.d.access ?? access)(p, constants.W_OK)
        return true
      } catch {
        return false
      }
    }
    const reason = await inPlaceBlocker(bundleOf(this.d.execPath), canWrite)
    if (reason) this.d.logger.info('this install cannot update itself', { reason })
    return reason === undefined
  }

  pickFile(feed: Feed): FeedFile | undefined {
    return feed.files.find((f) => new URL(f.url).pathname.toLowerCase().endsWith('.zip'))
  }

  async download(entry: UpdateEntry, onProgress: (percent: number) => void, signal: AbortSignal): Promise<void> {
    const dir = join(this.updatesDir, entry.version)
    await this.rm(dir)
    await mkdir(dir, { recursive: true })
    try {
      const zip = join(dir, 'update.zip')
      await this.fetchTo(entry, zip, onProgress, signal)
      const extracted = join(dir, 'extracted')
      await mkdir(extracted)
      await this.exec('/usr/bin/ditto', ['-x', '-k', zip, extracted])
      const app = (await readdir(extracted)).find((n) => n.endsWith('.app'))
      if (!app) throw new Error('the update archive contains no app')
      const appPath = join(extracted, app)
      await this.verifyBundle(appPath, entry.version)
      this.staged = { version: entry.version, app: appPath }
      this.d.logger.info('update verified', { version: entry.version })
    } catch (e) {
      await this.rm(dir)
      throw e
    }
  }

  private async fetchTo(entry: UpdateEntry, file: string, onProgress: (p: number) => void, signal: AbortSignal): Promise<void> {
    this.d.logger.info('downloading update', { version: entry.version, url: stripQuery(entry.url), size: entry.size })
    const res = await (this.d.fetch ?? fetch)(entry.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]), redirect: 'follow' })
    if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`)
    const hash = createHash('sha512')
    const out = createWriteStream(file)
    let received = 0
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk)
        received += chunk.length
        if (received > entry.size) throw new Error('the download is larger than announced')
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', r))
        onProgress((received / entry.size) * 100)
      }
    } finally {
      await new Promise<void>((r) => out.end(r))
    }
    if (received !== entry.size) throw new Error(`size mismatch: got ${received}, expected ${entry.size}`)
    if (hash.digest('base64') !== entry.sha512) throw new Error('SHA-512 mismatch')
  }

  /** The extracted bundle must be this app, the announced version, validly signed and contain our architecture. */
  private async verifyBundle(app: string, version: string): Promise<void> {
    await this.exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    const plist = join(app, 'Contents', 'Info.plist')
    const read = async (key: string): Promise<string> => (await this.exec('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])).stdout.trim()
    const id = await read('CFBundleIdentifier')
    if (id !== BUNDLE_ID) throw new Error(`unexpected bundle id ${id}`)
    const v = await read('CFBundleShortVersionString')
    if (v !== version) throw new Error(`unexpected version ${v}, expected ${version}`)
    const exe = await read('CFBundleExecutable')
    const archs = (await this.exec('/usr/bin/lipo', ['-archs', join(app, 'Contents', 'MacOS', exe)])).stdout.trim().split(/\s+/)
    if (!archs.includes(archName(this.d.arch))) throw new Error(`the new app has no ${archName(this.d.arch)} code (${archs.join(', ')})`)
  }

  async apply(opts: { relaunch: boolean }): Promise<void> {
    const staged = this.staged
    const bundle = bundleOf(this.d.execPath)
    if (!staged || !bundle) throw new Error('nothing is staged')
    await mkdir(this.updatesDir, { recursive: true })
    const script = join(this.updatesDir, 'apply.sh')
    await copyFile(this.d.scriptSource, script)
    const marker = await this.readMarker()
    marker.pending = { from: this.d.currentVersion, to: staged.version }
    await writeFile(this.markerFile, JSON.stringify(marker))
    const args = [script, String(this.d.pid), bundle, staged.app, join(this.updatesDir, 'previous'), this.logFile, opts.relaunch ? '1' : '0', '1']
    this.d.logger.info('starting the update script', { from: this.d.currentVersion, to: staged.version, relaunch: opts.relaunch })
    if (this.d.spawnDetached) this.d.spawnDetached('/bin/sh', args)
    else spawn('/bin/sh', args, { detached: true, stdio: 'ignore' }).unref()
  }

  async startup(): Promise<{ failed?: { version: string; attempts: number } }> {
    const marker = await this.readMarker()
    let changed = false
    let cleanup: string[] = []
    if (marker.pending) {
      const { from, to } = marker.pending
      if (this.d.currentVersion === to) {
        this.d.logger.info(`update applied ${from} → ${to}`)
        await this.log(`update applied ${from} → ${to}`)
        delete marker.failed
      } else {
        const attempts = (marker.failed?.version === to ? marker.failed.attempts : 0) + 1
        marker.failed = { version: to, attempts }
        this.d.logger.warn(`update ${from} → ${to} did not take effect (rolled back); attempt ${attempts}`)
        await this.log(`still on ${this.d.currentVersion}: update to ${to} did not take effect (attempt ${attempts})`)
      }
      delete marker.pending
      changed = true
      // Best effort and after the marker is saved below: leftovers must not make the next start think it is still pending.
      cleanup = [join(this.updatesDir, 'previous'), join(this.updatesDir, to)]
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

  private async readMarker(): Promise<Marker> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.markerFile, 'utf8'))
      return typeof raw === 'object' && raw !== null ? (raw as Marker) : {}
    } catch {
      return {}
    }
  }

  private async writeMarker(m: Marker): Promise<void> {
    await mkdir(this.updatesDir, { recursive: true })
    await writeFile(this.markerFile, JSON.stringify(m))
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
