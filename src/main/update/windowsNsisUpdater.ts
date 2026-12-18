import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { realish } from '@adapters/paths'
import type { Logger } from '@core/ports'
import { isNewer, stripQuery } from './feed'
import type { Feed } from './feed'
import { UpdateBlockedError } from './UpdateService'
import type { PlatformUpdater, UpdateEntry } from './UpdateService'
import { downloadVerified } from './verifiedDownload'

export const WINDOWS_INSTALLER = 'MC-World-Launcher-windows-x64-setup.exe'
const WINDOWS_EXE = 'MC World Launcher.exe'
// electron-builder's stable UUIDv5 for appId fun.egorka.mcworld.launcher (including older installers).
const INSTALL_KEY = 'HKCU\\Software\\65c7ffed-a0cc-5c3a-b6d9-f6cad732a529'
const MAX_INSTALLER_BYTES = 1024 ** 3
const attemptSchema = z.object({ version: z.string(), attempts: z.number().int().positive(), from: z.string().optional() })
const execFileAsync = promisify(execFile)

interface WindowsUpdaterDeps {
  execPath: string
  userDataDir: string
  currentVersion: string
  protectedDirs: () => string[]
  logger: Logger
  fetch?: typeof fetch
  installedDir?: () => Promise<string | undefined>
  launchInstaller?: (file: string, args: string[]) => Promise<void>
}

async function registeredInstallDir(): Promise<string | undefined> {
  const systemRoot = process.env['SystemRoot']
  if (!systemRoot || !isAbsolute(systemRoot)) return undefined
  const { stdout } = await execFileAsync(join(systemRoot, 'System32', 'reg.exe'), ['query', INSTALL_KEY, '/v', 'InstallLocation', '/reg:64'], { windowsHide: true })
  return /^\s*InstallLocation\s+REG_SZ\s+(.+)$/mi.exec(stdout)?.[1]?.trim()
}

function spawnDetached(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: dirname(file), detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)
}

export class WindowsNsisUpdater implements PlatformUpdater {
  readonly platform = 'windows'
  private readonly dir: string
  private readonly installer: string
  private readonly marker: string
  private staged: UpdateEntry | undefined
  private lastAttempt: z.infer<typeof attemptSchema> | undefined
  private appliedVersion: string | undefined

  constructor(private readonly d: WindowsUpdaterDeps) {
    this.dir = join(d.userDataDir, 'windows-update')
    this.installer = join(this.dir, WINDOWS_INSTALLER)
    this.marker = join(this.dir, 'attempt.json')
  }

  async canUpdateInPlace(): Promise<boolean> {
    try {
      const installed = await (this.d.installedDir ?? registeredInstallDir)()
      if (!installed || !isAbsolute(installed)) return false
      const installDir = await realpath(installed)
      const exe = await realpath(this.d.execPath)
      if (relative(installDir, dirname(exe)) || basename(exe) !== WINDOWS_EXE) return false
      for (const dir of [this.d.userDataDir, ...this.d.protectedDirs()]) {
        // Check the paths NSIS will see as well as their targets. Windows can represent an existing
        // directory using both a long name and an 8.3 alias, including in the runner's temp directory.
        if (contains(dir, installed) || contains(installed, dir)) return false
        const path = realish(dir)
        const canonicalInstall = realish(installed)
        if (contains(path, canonicalInstall) || contains(canonicalInstall, path)) return false
      }
      await access(installDir, constants.W_OK)
      return true
    } catch {
      return false
    }
  }

  pickFile(feed: Feed) {
    return feed.files.find((f) => new URL(f.url).pathname.endsWith(`/${WINDOWS_INSTALLER}`))
  }

  async download(entry: UpdateEntry, onProgress: (p: number) => void, signal: AbortSignal): Promise<void> {
    if (!entry.sha256 || !Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > MAX_INSTALLER_BYTES) {
      throw new Error('the Windows installer has invalid signed metadata')
    }
    this.staged = undefined
    await mkdir(this.dir, { recursive: true })
    const partial = `${this.installer}.part`
    await rm(partial, { force: true })
    await rm(this.installer, { force: true })
    this.d.logger.info('downloading update', { version: entry.version, url: stripQuery(entry.url), size: entry.size })
    try {
      await downloadVerified(entry, partial, onProgress, signal, this.d.fetch)
      await rename(partial, this.installer)
      this.staged = entry
    } catch (e) {
      await rm(partial, { force: true }).catch(() => undefined)
      throw e
    }
  }

  async apply({ relaunch }: { relaunch: boolean }): Promise<void> {
    const entry = this.staged
    if (!entry) throw new Error('no verified Windows installer is staged')
    if (!(await this.canUpdateInPlace())) throw new UpdateBlockedError('this is no longer a writable per-user NSIS installation')
    // Recheck the on-disk executable against the signed digest before opening it as a process.
    const hash = createHash('sha256')
    let size = 0
    try {
      for await (const chunk of createReadStream(this.installer)) {
        size += chunk.length
        if (size > entry.size) throw new Error('the staged Windows installer has changed')
        hash.update(chunk)
      }
      if (size !== entry.size || hash.digest('hex') !== entry.sha256) throw new Error('the staged Windows installer has changed')
    } catch (e) {
      this.staged = undefined
      await rm(this.installer, { force: true }).catch(() => undefined)
      throw e
    }
    const attempts = this.lastAttempt?.version === entry.version ? this.lastAttempt.attempts + 1 : 1
    const next = { version: entry.version, attempts, from: this.d.currentVersion }
    await writeFile(`${this.marker}.tmp`, JSON.stringify(next))
    await rename(`${this.marker}.tmp`, this.marker)
    this.lastAttempt = next
    // electron-builder's silent, per-user upgrade path. The installer lets Electron quit before replacing its files.
    const args = ['--updated', '/S', '/currentuser', ...(relaunch ? ['--force-run'] : [])]
    await (this.d.launchInstaller ?? spawnDetached)(this.installer, args)
  }

  async startup(): Promise<{ failed?: { version: string; attempts: number }; previousVersion?: string; justInstalled?: boolean }> {
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(this.marker, 'utf8'))
    } catch {
      return {}
    }
    const attempt = attemptSchema.safeParse(raw)
    if (!attempt.success) return {}
    if (isNewer(attempt.data.version, this.d.currentVersion)) {
      this.lastAttempt = attempt.data
      return { failed: { version: attempt.data.version, attempts: attempt.data.attempts } }
    }
    this.appliedVersion = attempt.data.version
    // The installer replaced the app: the marker written before the hand-over knows which version it replaced.
    const { from } = attempt.data
    if (from && isNewer(this.d.currentVersion, from)) return { previousVersion: from }
    // Installed by an older launcher whose marker has no `from`: the marker still proves this version was just installed.
    return attempt.data.version === this.d.currentVersion ? { justInstalled: true } : {}
  }

  async confirmHealthy(): Promise<void> {
    if (!this.appliedVersion) return
    await rm(this.installer, { force: true })
    await rm(this.marker, { force: true })
    this.d.logger.info('Windows update started successfully', { version: this.d.currentVersion, target: this.appliedVersion })
    this.appliedVersion = undefined
  }
}
