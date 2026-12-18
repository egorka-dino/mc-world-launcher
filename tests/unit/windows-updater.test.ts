import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WINDOWS_INSTALLER, WindowsNsisUpdater } from '../../src/main/update/windowsNsisUpdater'

const bytes = Buffer.from('installer bytes')
const entry = {
  version: '0.2.4',
  url: `https://updates.test/${WINDOWS_INSTALLER}`,
  size: bytes.length,
  sha512: createHash('sha512').update(bytes).digest('base64'),
  sha256: createHash('sha256').update(bytes).digest('hex'),
}
let root: string
let installDir: string
let userDataDir: string
let execPath: string
const launchInstaller = vi.fn(async () => undefined)
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mcwl-nsis-'))
  installDir = join(root, 'install')
  userDataDir = join(root, 'data')
  execPath = join(installDir, 'MC World Launcher.exe')
  await Promise.all([mkdir(installDir), mkdir(userDataDir)])
  await writeFile(execPath, '')
  launchInstaller.mockClear()
})
afterEach(() => rm(root, { force: true, recursive: true }))

function updater(registered = installDir, gameDir = join(userDataDir, 'game'), currentVersion = '0.2.3') {
  return new WindowsNsisUpdater({
    execPath, userDataDir, currentVersion, logger, launchInstaller,
    protectedDirs: () => [gameDir],
    installedDir: async () => registered,
    fetch: async () => new Response(new Uint8Array(bytes)),
  })
}

describe('Windows NSIS update', () => {
  it('only updates the running per-user installation outside the game and profile directories', async () => {
    expect(await updater().canUpdateInPlace()).toBe(true)
    expect(await updater(userDataDir).canUpdateInPlace()).toBe(false)
    expect(await updater(installDir, join(installDir, 'game')).canUpdateInPlace()).toBe(false)
  })

  it('refuses to execute a cached installer changed since verification', async () => {
    const update = updater()
    await update.download(entry, vi.fn(), new AbortController().signal)
    await writeFile(join(userDataDir, 'windows-update', WINDOWS_INSTALLER), Buffer.alloc(bytes.length))
    await expect(update.apply({ relaunch: false })).rejects.toThrow('installer has changed')
    expect(launchInstaller).not.toHaveBeenCalled()
  })

  it('hands off the verified file silently and only asks NSIS to relaunch on an explicit restart', async () => {
    const update = updater()
    await update.download(entry, vi.fn(), new AbortController().signal)
    await update.apply({ relaunch: true })
    expect(launchInstaller).toHaveBeenCalledWith(
      join(userDataDir, 'windows-update', WINDOWS_INSTALLER), ['--updated', '/S', '/currentuser', '--force-run'],
    )
    expect(await updater().startup()).toEqual({ failed: { version: '0.2.4', attempts: 1 } })
  })

  it('tells the new version which version the installer replaced, until the healthy start clears the marker', async () => {
    const update = updater()
    await update.download(entry, vi.fn(), new AbortController().signal)
    await update.apply({ relaunch: true })
    const installed = updater(installDir, join(userDataDir, 'game'), '0.2.4')
    expect(await installed.startup()).toEqual({ previousVersion: '0.2.3' })
    await installed.confirmHealthy()
    expect(await updater(installDir, join(userDataDir, 'game'), '0.2.4').startup()).toEqual({})
  })

  it('confirms an install from an older marker without `from`, but not a clean start', async () => {
    await mkdir(join(userDataDir, 'windows-update'))
    await writeFile(join(userDataDir, 'windows-update', 'attempt.json'), JSON.stringify({ version: '0.2.4', attempts: 1 }))
    expect(await updater(installDir, join(userDataDir, 'game'), '0.2.4').startup()).toEqual({ justInstalled: true })
    await rm(join(userDataDir, 'windows-update'), { recursive: true })
    expect(await updater(installDir, join(userDataDir, 'game'), '0.2.4').startup()).toEqual({})
  })
})
