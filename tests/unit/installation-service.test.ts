import { describe, expect, it, vi } from 'vitest'
import { InstallationServiceImpl } from '../../src/core/services/InstallationService'
import type { MinecraftInstaller } from '../../src/core/ports'
import { LauncherError } from '../../src/shared/errors'
import { spyLogger } from '../helpers/testDeps'

const meta = { id: '1.21.1', url: 'https://x/1.json', sha1: 'a'.repeat(40), releaseTime: '2024-01-01T00:00:00Z' }
function make(installer: Partial<MinecraftInstaller>) {
  const full: MinecraftInstaller = { diagnose: async () => null, install: async () => undefined, javaRequirement: async () => null, ...installer }
  const svc = new InstallationServiceImpl({ installer: full, versions: { getMeta: async () => meta }, settings: { get: () => ({ gameDir: '/g' }) as never }, logger: spyLogger() })
  return svc
}

describe('InstallationService', () => {
  it('status: null → installed, no version JSON → missing, other issues → partial', async () => {
    expect(await make({ diagnose: async () => null }).status('v')).toBe('installed')
    expect(await make({ diagnose: async () => ({ missingVersionJson: true, brokenJar: false, brokenLibraries: 0, brokenAssets: 0, assetIndexBroken: false }) }).status('v')).toBe('missing')
    expect(await make({ diagnose: async () => ({ missingVersionJson: false, brokenJar: false, brokenLibraries: 0, brokenAssets: 1, assetIndexBroken: false }) }).status('v')).toBe('partial')
  })

  it('install passes meta, game dir, progress and signal to the installer', async () => {
    const install = vi.fn(async () => undefined)
    const ac = new AbortController()
    const onProgress = vi.fn()
    await make({ install }).install('1.21.1', onProgress, ac.signal)
    expect(install).toHaveBeenCalledWith(meta, '/g', onProgress, ac.signal)
  })

  it('an already-aborted signal rejects with CANCELLED without calling the installer', async () => {
    const install = vi.fn()
    const ac = new AbortController()
    ac.abort()
    await expect(make({ install }).install('1.21.1', () => undefined, ac.signal)).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(install).not.toHaveBeenCalled()
  })

  it('keeps LauncherErrors and wraps raw errors with the mapped code', async () => {
    await expect(make({ install: async () => { throw new LauncherError('CHECKSUM_MISMATCH') } }).install('v', () => undefined, new AbortController().signal)).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })
    await expect(make({ install: async () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }) } }).install('v', () => undefined, new AbortController().signal)).rejects.toMatchObject({ code: 'DISK_FULL' })
  })
})
