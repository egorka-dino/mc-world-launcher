import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { javaMajor, managedJavaPath, mojangPlatformKey, normalizeArch, parseJavaProbeOutput } from '../../src/adapters/xmcl/javaRuntime'
import { JavaServiceImpl, selectJava } from '../../src/core/services/JavaService'
import type { JavaRuntimeInstaller } from '../../src/core/ports'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import { SettingsServiceImpl } from '../../src/core/services/SettingsService'
import type { JavaProbe, ResolvedJava } from '../../src/shared/java'
import { LauncherError } from '../../src/shared/errors'
import { spyLogger, system } from '../helpers/testDeps'

const REQ = { component: 'java-runtime-delta', major: 21 }
const j = (source: ResolvedJava['source'], major: number, arch: ResolvedJava['arch'], path = `/${source}/${major}/${arch}`): ResolvedJava => ({ path, version: `${major}.0.1`, major, arch, source })

describe('selectJava', () => {
  it('prefers a managed runtime over a system one', () => {
    const r = selectJava(REQ, [j('system', 21, 'arm64'), j('managed', 21, 'arm64')], 'arm64')
    expect(r).toEqual({ found: j('managed', 21, 'arm64') })
  })
  it('uses a system Java when there is no managed one', () => {
    expect(selectJava(REQ, [j('system', 17, 'arm64'), j('system', 21, 'arm64')], 'arm64')).toEqual({ found: j('system', 21, 'arm64') })
  })
  it('rejects the wrong major', () => {
    expect(selectJava(REQ, [j('managed', 17, 'arm64'), j('system', 25, 'arm64')], 'arm64')).toEqual({ missing: REQ })
  })
  it('rejects x64 on arm64 (and arm64 on x64, and unknown arch)', () => {
    expect(selectJava(REQ, [j('system', 21, 'x64')], 'arm64')).toEqual({ missing: REQ })
    expect(selectJava(REQ, [j('system', 21, 'arm64')], 'x64')).toEqual({ missing: REQ })
    expect(selectJava(REQ, [j('system', 21, 'other')], 'arm64')).toEqual({ missing: REQ })
  })
  it('nothing suitable → missing with component java-runtime-delta, major 21', () => {
    expect(selectJava(REQ, [], 'arm64')).toEqual({ missing: { component: 'java-runtime-delta', major: 21 } })
  })
})

describe('probe parsing and helpers', () => {
  it('parses versions and arch', () => {
    expect(javaMajor('21.0.13.1')).toBe(21)
    expect(javaMajor('1.8.0_513')).toBe(8)
    expect(javaMajor('17')).toBe(17)
    expect(javaMajor('abc')).toBeUndefined()
    expect(normalizeArch('aarch64')).toBe('arm64')
    expect(normalizeArch('x86_64')).toBe('x64')
    expect(normalizeArch('amd64')).toBe('x64')
    expect(normalizeArch('riscv64')).toBe('other')
  })
  it('parseJavaProbeOutput rejects non-Java text', () => {
    expect(() => parseJavaProbeOutput('Unable to locate a Java Runtime', '/usr/bin/java')).toThrow(LauncherError)
  })
  it('maps Mojang platform keys', () => {
    expect(mojangPlatformKey('darwin', 'arm64')).toBe('mac-os-arm64')
    expect(mojangPlatformKey('darwin', 'x64')).toBe('mac-os')
    expect(mojangPlatformKey('win32', 'x64')).toBe('windows-x64')
    expect(mojangPlatformKey('linux', 'x64')).toBe('linux')
    expect(() => mojangPlatformKey('freebsd', 'x64')).toThrow(LauncherError)
  })
  it('knows the java path inside a managed runtime', () => {
    expect(managedJavaPath(join('/r', 'java-runtime-delta'), 'darwin')).toBe(join('/r', 'java-runtime-delta', 'jre.bundle', 'Contents', 'Home', 'bin', 'java'))
    expect(managedJavaPath(join('/r', 'x'), 'linux')).toBe(join('/r', 'x', 'bin', 'java'))
    expect(managedJavaPath(join('/r', 'x'), 'win32')).toBe(join('/r', 'x', 'bin', 'java.exe'))
  })
})

describe('JavaService (fake runtime)', () => {
  function make(opts: { fetchRequirement?: (id: string) => Promise<{ component: string; major: number }>; probes?: Record<string, JavaProbe>; scan?: JavaProbe[]; installError?: unknown; java?: object; approved?: string[] | 'all' } = {}) {
    const settings = new SettingsServiceImpl({ store: new MemoryStore(), system: system(16), defaultGameDir: '/g', logger: spyLogger() })
    const probeSpy = vi.fn()
    settings.update({ selectedVersion: '1.21.1' }) // the fake runtime below is Java 21
    if (opts.java) settings.update({ java: opts.java as never })
    const probes = { ...opts.probes }
    const install = vi.fn(async (_c: string, dest: string) => {
      if (opts.installError) throw opts.installError
      const p = managedJavaPath(dest, 'darwin')
      probes[p] = { path: p, version: '21.0.13.1', major: 21, arch: 'arm64' }
      return p
    })
    const runtime: JavaRuntimeInstaller = {
      probe: async (p) => { probeSpy(p); const r = probes[p]; if (!r) throw new LauncherError('JAVA_INVALID'); return r },
      scan: async () => opts.scan ?? [],
      install,
    }
    const svc = new JavaServiceImpl({
      settings, runtime, system: system(16), runtimesDir: '/rt', logger: spyLogger(),
      installer: { javaRequirement: async () => null },
      ...(opts.fetchRequirement ? { fetchRequirement: opts.fetchRequirement } : {}),
      isApprovedCustom: (path) => opts.approved === undefined || opts.approved === 'all' || opts.approved.includes(path),
      managedJavaPath: (d) => managedJavaPath(d, 'darwin'),
    })
    return { svc, install, probeSpy }
  }
  const p = (path: string, major: number, arch: JavaProbe['arch'] = 'arm64'): JavaProbe => ({ path, version: `${major}.0`, major, arch })

  it('requirement falls back to the known table and fails for unknown versions', async () => {
    const { svc } = make()
    expect(await svc.requirement('1.21.1')).toEqual(REQ)
    await expect(svc.requirement('1.20.1')).rejects.toMatchObject({ code: 'JAVA_NOT_FOUND' })
  })

  it('auto: nothing installed → missing; ensure installs once and returns a managed Java', async () => {
    const { svc, install } = make()
    expect(await svc.resolve('1.21.1')).toEqual({ missing: REQ })
    const j1 = await svc.ensure('1.21.1', () => undefined, new AbortController().signal)
    expect(j1).toMatchObject({ source: 'managed', major: 21, path: managedJavaPath(join('/rt', REQ.component), 'darwin') })
    expect(install).toHaveBeenCalledTimes(1)
    // a second ensure finds the managed runtime and does not download again
    await svc.ensure('1.21.1', () => undefined, new AbortController().signal)
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('auto: uses a suitable system Java without installing', async () => {
    const { svc, install } = make({ scan: [p('/sys/java17', 17), p('/sys/java21x64', 21, 'x64'), p('/sys/java21', 21)] })
    expect(await svc.resolve('1.21.1')).toEqual({ found: { ...p('/sys/java21', 21), source: 'system' } })
    await svc.ensure('1.21.1', () => undefined, new AbortController().signal)
    expect(install).not.toHaveBeenCalled()
  })

  it('custom path is honored and never auto-replaced', async () => {
    const ok = make({ java: { mode: 'custom', path: '/c/java' }, probes: { '/c/java': p('/c/java', 21) }, scan: [p('/sys/java21', 21)] })
    expect(await ok.svc.resolve('1.21.1')).toMatchObject({ found: { path: '/c/java', source: 'custom' } })
    const wrong = make({ java: { mode: 'custom', path: '/c/java17' }, probes: { '/c/java17': p('/c/java17', 17) }, scan: [p('/sys/java21', 21)] })
    await expect(wrong.svc.resolve('1.21.1')).rejects.toMatchObject({ code: 'JAVA_WRONG_VERSION', params: { required: 21, found: 17 } })
    await expect(wrong.svc.ensure('1.21.1', () => undefined, new AbortController().signal)).rejects.toMatchObject({ code: 'JAVA_WRONG_VERSION' })
    expect(wrong.install).not.toHaveBeenCalled()
  })

  it('validateCustom reports invalid, wrong version and wrong arch', async () => {
    const { svc } = make({ probes: { '/a': p('/a', 17), '/b': p('/b', 21, 'x64'), '/c': p('/c', 21) } })
    await expect(svc.validateCustom('/nope')).rejects.toMatchObject({ code: 'JAVA_INVALID' })
    await expect(svc.validateCustom('/a')).rejects.toMatchObject({ code: 'JAVA_WRONG_VERSION' })
    await expect(svc.validateCustom('/b')).rejects.toMatchObject({ code: 'JAVA_WRONG_ARCH', params: { arch: 'arm64' } })
    expect((await svc.validateCustom('/c')).major).toBe(21)
  })

  it('an unverified version that is not installed and not in the table gets its requirement from the official version JSON (review finding 10)', async () => {
    const fetchRequirement = vi.fn(async () => ({ component: 'java-runtime-gamma', major: 17 }))
    const { svc } = make({ fetchRequirement, scan: [p('/sys/java17', 17)] })
    expect(await svc.requirement('1.20.4')).toEqual({ component: 'java-runtime-gamma', major: 17 })
    expect(await svc.resolve('1.20.4')).toMatchObject({ found: { path: '/sys/java17' } })
    const ensured = await svc.ensure('1.20.4', () => undefined, new AbortController().signal)
    expect(ensured.major).toBe(17)
    expect(await svc.requirement('1.21.1')).toEqual(REQ) // the known table wins without a download
    expect(fetchRequirement).not.toHaveBeenCalledWith('1.21.1')
  })

  it('a failing requirement download is reported with its own code, not as a missing Java', async () => {
    const { svc } = make({ fetchRequirement: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }) } })
    await expect(svc.requirement('1.20.4')).rejects.toMatchObject({ code: 'ENOTFOUND' })
  })

  it('a custom Java that was not chosen with the dialog is never run (review finding 1)', async () => {
    const sneaky = make({ java: { mode: 'custom', path: '/tmp/evil.sh' }, probes: { '/tmp/evil.sh': p('/tmp/evil.sh', 21) }, approved: [] })
    await expect(sneaky.svc.resolve('1.21.1')).rejects.toMatchObject({ code: 'JAVA_INVALID' })
    await expect(sneaky.svc.validateCustom('/tmp/evil.sh')).rejects.toMatchObject({ code: 'JAVA_INVALID' })
    await expect(sneaky.svc.ensure('1.21.1', () => undefined, new AbortController().signal)).rejects.toMatchObject({ code: 'JAVA_INVALID' })
    expect(sneaky.probeSpy).not.toHaveBeenCalledWith('/tmp/evil.sh')
    const ok = make({ java: { mode: 'custom', path: '/c/java' }, probes: { '/c/java': p('/c/java', 21) }, approved: ['/c/java'] })
    expect(await ok.svc.resolve('1.21.1')).toMatchObject({ found: { path: '/c/java', source: 'custom' } })
  })

  it('detect() lists the managed runtime first once it is installed', async () => {
    const managedPath = managedJavaPath(join('/rt', REQ.component), 'darwin')
    const none = make({ scan: [p('/sys/java21', 21)] })
    expect((await none.svc.detect()).map((x) => x.path)).toEqual(['/sys/java21'])
    const withManaged = make({ scan: [p('/sys/java21', 21), p(managedPath, 21)], probes: { [managedPath]: p(managedPath, 21) } })
    expect((await withManaged.svc.detect()).map((x) => x.path)).toEqual([managedPath, '/sys/java21'])
    expect((await withManaged.svc.detect()).map((x) => x.origin)).toEqual(['managed', 'system'])
  })

  it('maps install failures: abort → CANCELLED, ENOSPC → DISK_FULL, others → JAVA_DOWNLOAD_FAILED', async () => {
    const run = (installError: unknown) => make({ installError }).svc.ensure('1.21.1', () => undefined, new AbortController().signal)
    await expect(run(new DOMException('aborted', 'AbortError'))).rejects.toMatchObject({ code: 'CANCELLED' })
    await expect(run(Object.assign(new Error('x'), { code: 'ENOSPC' }))).rejects.toMatchObject({ code: 'DISK_FULL' })
    await expect(run(new Error('HTTP 500'))).rejects.toMatchObject({ code: 'JAVA_DOWNLOAD_FAILED' })
  })
})
