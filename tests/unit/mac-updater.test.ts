import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BUNDLE_ID, MAX_ZIP_BYTES, MacZipUpdater, bundleOf, inPlaceBlocker } from '../../src/main/update/macZipUpdater'
import type { Exec, MacUpdaterDeps } from '../../src/main/update/macZipUpdater'
import { UpdateBlockedError } from '../../src/main/update/UpdateService'
import type { UpdateEntry } from '../../src/main/update/UpdateService'

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const body = Buffer.from('pretend this is a zip')
const sha = createHash('sha512').update(body).digest('base64')
const entry = (over: Partial<UpdateEntry> = {}): UpdateEntry => ({ version: '0.2.1', url: 'https://example.test/app.zip', sha512: sha, size: body.length, ...over })
const EXEC = '/Applications/MC World Launcher.app/Contents/MacOS/MC World Launcher'
const BUNDLE = '/Applications/MC World Launcher.app'
const signal = () => new AbortController().signal

const describeMac = describe.skipIf(process.platform === 'win32')

describeMac('bundleOf / inPlaceBlocker', () => {
  const ok = async () => true
  it('derives the bundle from <bundle>.app/Contents/MacOS/<executable> only', () => {
    expect(bundleOf(EXEC)).toBe(BUNDLE)
    expect(bundleOf('/usr/local/bin/node')).toBeUndefined()
    // an outer folder named *.app that merely contains the real launcher is not the bundle
    expect(bundleOf('/Users/k/Archive.app/Applications/MC World Launcher.app/Contents/MacOS/MC World Launcher')).toBe('/Users/k/Archive.app/Applications/MC World Launcher.app')
    expect(bundleOf('/A.app/Contents/MacOS/x/y')).toBeUndefined()
    expect(bundleOf('/A.app/Contents/Resources/x')).toBeUndefined()
    expect(bundleOf('/A.app/Contents/MacOS/../MacOS/x')).toBeUndefined()
    expect(bundleOf('relative/A.app/Contents/MacOS/x')).toBeUndefined()
  })

  it('allows a writable bundle in a writable folder', async () => {
    expect(await inPlaceBlocker('/Applications/X.app', ok)).toBeUndefined()
  })

  it.each([
    ['not a bundle', undefined, ok, [], /not running from an app bundle/],
    ['translocated', '/private/var/folders/ab/T/AppTranslocation/1234/d/X.app', ok, [], /translocated/],
    ['dmg volume', '/Volumes/MC World Launcher 0.2.0/X.app', ok, [], /disk image or volume/],
    ['bundle not writable', '/Applications/X.app', async (p: string) => p !== '/Applications/X.app', [], /bundle is not writable/],
    ['folder not writable', '/Applications/X.app', async (p: string) => p !== '/Applications', [], /folder containing the app is not writable/],
    ['game folder inside the bundle', '/Applications/X.app', ok, ['/Applications/X.app/Contents/game'], /overlaps/],
    ['bundle inside the data folder', '/Users/k/Library/Application Support/L/X.app', ok, ['/Users/k/Library/Application Support/L'], /overlaps/],
    ['bundle is the game folder', '/Applications/X.app', ok, ['/Applications/X.app'], /overlaps/],
  ])('refuses: %s', async (_n, bundle, canWrite, dirs, message) => {
    expect(await inPlaceBlocker(bundle, canWrite, dirs)).toMatch(message)
  })

  it('a sibling whose name only starts like the bundle does not overlap', async () => {
    expect(await inPlaceBlocker('/Applications/X.app', ok, ['/Applications/X.app-data'])).toBeUndefined()
  })
})

interface Opts {
  exec?: Partial<Record<string, string | Error>>
  chunks?: Buffer[]
  status?: number
  archs?: string
  zipinfo?: string
  /** What `/bin/sh <script> recover|finalize` prints. */
  helper?: Partial<Record<'recover' | 'finalize', string>>
  links?: { name: string; target: string }[]
  special?: boolean
  extraTopLevel?: string[]
  installedId?: string
  writable?: (p: string) => boolean
  spawn?: () => Promise<void>
  protectedDirs?: string[]
  execPath?: string
  realpath?: string
  fetchBody?: ConstructorParameters<typeof Response>[0]
  headers?: Record<string, string>
  pid?: number
}

function make(opts: Opts = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'mcwl-upd-'))
  const calls: string[][] = []
  const plist = (key: string, path: string): string => {
    const staged = path.includes('/extracted/')
    const table: Record<string, string> = {
      CFBundleIdentifier: staged ? BUNDLE_ID : (opts.installedId ?? BUNDLE_ID),
      CFBundleShortVersionString: staged ? '0.2.1' : '0.2.0',
      CFBundleExecutable: 'MC World Launcher',
    }
    return table[key]!
  }
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args])
    const name = file.split('/').pop()
    if (name === 'ditto') {
      const dest = args[3]!
      mkdirSync(join(dest, 'MC World Launcher.app', 'Contents'), { recursive: true })
      for (const l of opts.links ?? []) symlinkSync(l.target, join(dest, 'MC World Launcher.app', 'Contents', l.name))
      for (const n of opts.extraTopLevel ?? []) mkdirSync(join(dest, n))
      return { stdout: '' }
    }
    if (name === 'zipinfo') return { stdout: opts.zipinfo ?? '1 files, 100 bytes uncompressed, 50 bytes compressed:  50.0%\n' }
    if (name === 'find') {
      if (args.includes('-print0')) return { stdout: (opts.links ?? []).map((l) => join(args[0]!, 'MC World Launcher.app', 'Contents', l.name)).join('\0') + '\0' }
      return { stdout: opts.special ? '/x/fifo\n' : '' }
    }
    if (name === 'du') return { stdout: '1024\t/x\n' }
    if (name === 'codesign') {
      const r = opts.exec?.['codesign']
      if (r instanceof Error) throw r
      return { stdout: '' }
    }
    if (name === 'plutil') {
      const key = args[1]!
      const r = opts.exec?.[key]
      if (r instanceof Error) throw r
      return { stdout: `${r ?? plist(key, args[5]!)}\n` }
    }
    if (name === 'lipo') return { stdout: `${opts.archs ?? 'x86_64 arm64'}\n` }
    if (name === 'sh') return { stdout: `outcome=${opts.helper?.[args[1] as 'recover' | 'finalize'] ?? 'none'}\n` }
    throw new Error(`unexpected ${file}`)
  }
  const chunks = opts.chunks ?? [body]
  const fetchImpl = (async () => new Response(opts.fetchBody ?? new Blob(chunks), { status: opts.status ?? 200, ...(opts.headers ? { headers: opts.headers } : {}) })) as unknown as typeof fetch
  const spawned: string[][] = []
  const scriptSource = join(userData, 'src.sh')
  writeFileSync(scriptSource, '#!/bin/sh\n')
  const deps: MacUpdaterDeps = {
    execPath: opts.execPath ?? EXEC, userDataDir: userData, currentVersion: '0.2.0', arch: 'arm64', pid: opts.pid ?? 4242, scriptSource, logger, fetch: fetchImpl, exec,
    realpath: async () => opts.realpath ?? opts.execPath ?? EXEC,
    access: async (p) => { if (opts.writable && !opts.writable(p)) throw new Error('EACCES') },
    spawnDetached: async (f, a) => { spawned.push([f, ...a]); await opts.spawn?.() },
    ...(opts.protectedDirs ? { protectedDirs: () => opts.protectedDirs! } : {}),
  }
  return { opts, updater: new MacZipUpdater(deps), deps, userData, calls, spawned, updates: join(userData, 'updates') }
}

describeMac('MacZipUpdater.canUpdateInPlace', () => {
  it('true for the real launcher bundle, in a writable place', async () => {
    expect(await make().updater.canUpdateInPlace()).toBe(true)
  })
  it.each([
    ['another bundle id', { installedId: 'com.evil.outer' }],
    ['the executable is not the bundle executable', { execPath: '/Applications/MC World Launcher.app/Contents/MacOS/Other' }],
    ['not writable', { writable: () => false }],
    ['a protected folder inside the bundle', { protectedDirs: ['/Applications/MC World Launcher.app/Contents/Resources/game'] }],
  ] as [string, Opts][])('false: %s', async (_n, opts) => {
    expect(await make(opts).updater.canUpdateInPlace()).toBe(false)
  })
  it('uses the canonical path: the symlink is resolved before anything is judged', async () => {
    expect(await make({ execPath: '/Users/k/link/MC World Launcher', realpath: EXEC }).updater.canUpdateInPlace()).toBe(true)
    expect(await make({ execPath: EXEC, realpath: '/Users/k/Archive.app/Contents/MacOS/Other' }).updater.canUpdateInPlace()).toBe(false)
  })
})

describeMac('MacZipUpdater.download', () => {
  it('downloads, verifies size and SHA-512, inspects, extracts with ditto and checks the bundle', async () => {
    const t = make()
    const progress: number[] = []
    await t.updater.download(entry(), (p) => progress.push(p), signal())
    expect(progress.at(-1)).toBe(100)
    expect(t.calls.map((c) => c[0]!.split('/').pop())).toEqual(['zipinfo', 'ditto', 'find', 'find', 'du', 'codesign', 'plutil', 'plutil', 'plutil', 'lipo'])
    expect(t.calls[1]).toEqual(['/usr/bin/ditto', '-x', '-k', join(t.updates, '0.2.1', 'update.zip'), join(t.updates, '0.2.1', 'extracted')])
    expect(t.calls[5]!.slice(0, 4)).toEqual(['/usr/bin/codesign', '--verify', '--deep', '--strict'])
  })

  it('SHA-512 mismatch → throws and deletes the staging folder', async () => {
    const t = make()
    await expect(t.updater.download(entry({ sha512: createHash('sha512').update('x').digest('base64') }), () => undefined, signal())).rejects.toThrow('SHA-512')
    expect(existsSync(join(t.updates, '0.2.1'))).toBe(false)
    expect(t.calls).toHaveLength(0)
  })

  it('size mismatch and oversize downloads are rejected', async () => {
    await expect(make().updater.download(entry({ size: body.length + 1 }), () => undefined, signal())).rejects.toThrow('size mismatch')
    await expect(make().updater.download(entry({ size: body.length - 1 }), () => undefined, signal())).rejects.toThrow('larger than announced')
    await expect(make({ headers: { 'content-length': '999999' } }).updater.download(entry(), () => undefined, signal())).rejects.toThrow('larger than announced')
  })

  it('an announced size above the hard limit is refused before any request', async () => {
    const t = make()
    await expect(t.updater.download(entry({ size: MAX_ZIP_BYTES + 1 }), () => undefined, signal())).rejects.toThrow('not acceptable')
    await expect(t.updater.download(entry({ size: 0 }), () => undefined, signal())).rejects.toThrow('not acceptable')
    expect(t.calls).toHaveLength(0)
  })

  it('HTTP errors are rejected', async () => {
    await expect(make({ status: 404 }).updater.download(entry(), () => undefined, signal())).rejects.toThrow('404')
  })

  it('a write error (disk full, bad path) is a normal rejection, not a crash of main', async () => {
    const t = make()
    mkdirSync(join(t.updates, '0.2.1', 'update.zip'), { recursive: true }) // createWriteStream on a directory fails with EISDIR
    const updater = new MacZipUpdater({ ...t.deps, remove: async () => undefined })
    await expect(updater.download(entry(), () => undefined, signal())).rejects.toThrow()
    expect(t.calls).toHaveLength(0)
  })

  it('an aborted download throws and leaves no zip behind', async () => {
    const ac = new AbortController()
    ac.abort()
    const t = make()
    const aborting = (async (_u: string, init: RequestInit) => { init.signal?.throwIfAborted(); return new Response(body) }) as unknown as typeof fetch
    const u = new MacZipUpdater({ ...t.deps, fetch: aborting })
    await expect(u.download(entry(), () => undefined, ac.signal)).rejects.toThrow()
    expect(existsSync(join(t.updates, '0.2.1'))).toBe(false)
  })

  it('wrong bundle id → rejected and cleaned', async () => {
    const t = make({ exec: { CFBundleIdentifier: 'com.evil.app' } })
    await expect(t.updater.download(entry(), () => undefined, signal())).rejects.toThrow('unexpected bundle id')
    expect(existsSync(join(t.updates, '0.2.1'))).toBe(false)
  })

  it('wrong version → rejected', async () => {
    await expect(make({ exec: { CFBundleShortVersionString: '0.2.9' } }).updater.download(entry(), () => undefined, signal())).rejects.toThrow('unexpected version')
  })

  it('missing architecture → rejected', async () => {
    await expect(make({ archs: 'x86_64' }).updater.download(entry(), () => undefined, signal())).rejects.toThrow('no arm64 code')
  })

  it('invalid signature → rejected', async () => {
    await expect(make({ exec: { codesign: new Error('invalid signature') } }).updater.download(entry(), () => undefined, signal())).rejects.toThrow('invalid signature')
  })

  it.each([
    ['too many entries', '999999 files, 100 bytes uncompressed, 50 bytes compressed:  50.0%', /too many entries/],
    ['too large when extracted', '10 files, 99999999999 bytes uncompressed, 50 bytes compressed:  50.0%', /too large when extracted/],
    ['not inspectable', 'garbage', /cannot be inspected/],
  ])('archive %s → rejected before extraction', async (_n, zipinfo, message) => {
    const t = make({ zipinfo })
    await expect(t.updater.download(entry(), () => undefined, signal())).rejects.toThrow(message)
    expect(t.calls.some((c) => c[0]!.endsWith('ditto'))).toBe(false)
  })

  it('an archive with something besides exactly one app is rejected', async () => {
    await expect(make({ extraTopLevel: ['payload'] }).updater.download(entry(), () => undefined, signal())).rejects.toThrow('exactly one app')
  })

  it('special files and links leaving the folder are rejected; links inside it are fine', async () => {
    await expect(make({ special: true }).updater.download(entry(), () => undefined, signal())).rejects.toThrow('special file')
    await expect(make({ links: [{ name: 'evil', target: '../../../../etc' }] }).updater.download(entry(), () => undefined, signal())).rejects.toThrow('outside')
    await expect(make({ links: [{ name: 'abs', target: '/etc/passwd' }] }).updater.download(entry(), () => undefined, signal())).rejects.toThrow('outside')
    await expect(make({ links: [{ name: 'Current', target: 'Resources' }] }).updater.download(entry(), () => undefined, signal())).resolves.toBeUndefined()
  })

  it('a newer download removes the abandoned staging folders of other versions, but nothing else', async () => {
    const t = make()
    for (const n of ['0.2.5', '0.1.9', 'notes']) mkdirSync(join(t.updates, n), { recursive: true })
    writeFileSync(join(t.updates, 'state.json'), '{}')
    await t.updater.download(entry(), () => undefined, signal())
    expect(readdirSync(t.updates).sort()).toEqual(['0.2.1', 'notes', 'state.json'])
  })
})

describeMac('MacZipUpdater.apply', () => {
  const staged = async (t: ReturnType<typeof make>) => t.updater.download(entry(), () => undefined, signal())

  it('re-checks, takes the lock, writes the marker, copies the script and starts the helper with fixed arguments', async () => {
    const t = make({ protectedDirs: ['/Users/k/Games'] })
    await staged(t)
    await t.updater.apply({ relaunch: true })
    const [file, ...args] = t.spawned[0]!
    expect(file).toBe('/bin/sh')
    const marker = JSON.parse(readFileSync(join(t.updates, 'state.json'), 'utf8'))
    expect(marker.pending).toMatchObject({ from: '0.2.0', to: '0.2.1', bundle: BUNDLE })
    expect(args).toEqual([
      join(t.updates, 'apply.sh'), 'apply', marker.pending.txid, '4242', BUNDLE, join(t.updates, '0.2.1', 'extracted', 'MC World Launcher.app'),
      t.updates, join(t.userData, 'logs', 'update.log'), '1', '1', BUNDLE_ID, '0.2.1', t.userData, '/Users/k/Games',
    ])
    expect(readFileSync(join(t.updates, 'apply.sh'), 'utf8')).toContain('#!/bin/sh')
    expect(readFileSync(join(t.updates, 'lock', 'pid'), 'utf8').trim()).toBe('4242') // the helper takes it over when we exit
    const again = t.calls.filter((c) => c[0]!.endsWith('codesign')).length
    expect(again).toBe(2) // verified at download and once more right before the handoff
  })

  it('apply with nothing staged throws', async () => {
    await expect(make().updater.apply({ relaunch: false })).rejects.toThrow('nothing is staged')
  })

  it('conditions that changed after staging → UpdateBlockedError, nothing started, nothing written', async () => {
    let writable = true
    const t = make({ writable: () => writable })
    await staged(t)
    writable = false
    await expect(t.updater.apply({ relaunch: true })).rejects.toBeInstanceOf(UpdateBlockedError)
    expect(t.spawned).toHaveLength(0)
    expect(existsSync(join(t.updates, 'state.json'))).toBe(false)
    expect(existsSync(join(t.updates, 'lock'))).toBe(false)
  })

  it('a staged app that disappeared, or no longer verifies, is not handed over', async () => {
    const t = make()
    await staged(t)
    t.opts.exec = { codesign: new Error('invalid signature') } // verification fails the second time
    await expect(t.updater.apply({ relaunch: false })).rejects.toThrow('no longer valid')
    expect(t.spawned).toHaveLength(0)
    await expect(t.updater.apply({ relaunch: false })).rejects.toThrow('nothing is staged')
    const u = make()
    await staged(u)
    rmSync(join(u.updates, '0.2.1'), { recursive: true })
    await expect(u.updater.apply({ relaunch: false })).rejects.toThrow('no longer valid')
  })

  it('a helper that cannot start → rejects, releases the lock and restores the marker', async () => {
    const t = make({ spawn: async () => { throw new Error('spawn EAGAIN') } })
    await staged(t)
    await expect(t.updater.apply({ relaunch: false })).rejects.toThrow('EAGAIN')
    expect(existsSync(join(t.updates, 'lock'))).toBe(false)
    expect(JSON.parse(readFileSync(join(t.updates, 'state.json'), 'utf8')).pending).toBeUndefined()
  })

  it('another live process owns the lock → refuses; a dead owner\'s lock is taken over', async () => {
    const t = make()
    await staged(t)
    mkdirSync(join(t.updates, 'lock'), { recursive: true })
    writeFileSync(join(t.updates, 'lock', 'pid'), `${process.pid}\n`) // this test process is alive
    await expect(t.updater.apply({ relaunch: false })).rejects.toThrow('another update is in progress')
    expect(t.spawned).toHaveLength(0)
    writeFileSync(join(t.updates, 'lock', 'pid'), '999999\n') // no such process
    await t.updater.apply({ relaunch: false })
    expect(t.spawned).toHaveLength(1)
  })
})

describeMac('MacZipUpdater.startup / confirmHealthy', () => {
  const pending = { txid: 'tx-1', from: '0.2.0', to: '0.2.1', bundle: BUNDLE }
  const withMarker = (t: ReturnType<typeof make>, marker: object) => {
    mkdirSync(t.updates, { recursive: true })
    writeFileSync(join(t.updates, 'state.json'), JSON.stringify(marker))
  }
  const marker = (t: ReturnType<typeof make>) => JSON.parse(readFileSync(join(t.updates, 'state.json'), 'utf8'))

  it('no marker and no journal: nothing to do', async () => {
    const { updater } = make()
    expect(updater.platform).toBe('mac')
    expect(await updater.startup()).toEqual({})
  })

  it('applied and finalized by the helper (no journal left) → pending cleared, staging deleted', async () => {
    const t = make({ helper: { recover: 'none' } })
    withMarker(t, { pending: { ...pending, from: '0.1.0', to: '0.2.0' } })
    mkdirSync(join(t.updates, '0.2.0'), { recursive: true })
    expect(await t.updater.startup()).toEqual({ previousVersion: '0.1.0' })
    expect(logger.info).toHaveBeenCalledWith('update applied 0.1.0 → 0.2.0')
    expect(marker(t).pending).toBeUndefined()
    expect(existsSync(join(t.updates, '0.2.0'))).toBe(false)
    expect(readFileSync(join(t.userData, 'logs', 'update.log'), 'utf8')).toContain('update applied 0.1.0 → 0.2.0')
  })

  it('rolled back by the helper or by recovery → reported failed; the second rollback counts attempts; later starts still know', async () => {
    const t = make({ helper: { recover: 'rolled-back' } })
    withMarker(t, { pending })
    expect(await t.updater.startup()).toEqual({ failed: { version: '0.2.1', attempts: 1 } })
    withMarker(t, { pending, failed: { version: '0.2.1', attempts: 1 } })
    expect(await t.updater.startup()).toEqual({ failed: { version: '0.2.1', attempts: 2 } })
    expect(await t.updater.startup()).toEqual({ failed: { version: '0.2.1', attempts: 2 } })
    expect(readdirSync(t.updates)).toContain('state.json')
  })

  it('another process is mid-swap (busy) → nothing is changed or deleted', async () => {
    const t = make({ helper: { recover: 'busy' } })
    withMarker(t, { pending })
    mkdirSync(join(t.updates, '0.2.1'), { recursive: true })
    expect(await t.updater.startup()).toEqual({})
    expect(marker(t)).toEqual({ pending })
    expect(existsSync(join(t.updates, '0.2.1'))).toBe(true)
  })

  it('an unrecoverable journal counts as a failed attempt and says so in the log', async () => {
    const t = make({ helper: { recover: 'stuck' } })
    withMarker(t, { pending })
    expect(await t.updater.startup()).toEqual({ failed: { version: '0.2.1', attempts: 1 } })
    expect(readFileSync(join(t.userData, 'logs', 'update.log'), 'utf8')).toContain('could not be undone cleanly')
  })

  it('installed and running as the new version: stays pending, tells the helper its pid, and confirms only when healthy', async () => {
    const t = make({ helper: { recover: 'installed', finalize: 'confirmed' } })
    const upd = new MacZipUpdater({ ...t.deps, currentVersion: '0.2.1' })
    withMarker(t, { pending })
    mkdirSync(join(t.updates, '0.2.1'), { recursive: true })
    expect(await upd.startup()).toEqual({ previousVersion: '0.2.0' })
    expect(marker(t).pending).toBeDefined()
    expect(readFileSync(join(t.updates, 'started-tx-1'), 'utf8').trim()).toBe('4242')
    expect(existsSync(join(t.updates, 'confirmed-tx-1'))).toBe(false)
    await upd.confirmHealthy()
    expect(existsSync(join(t.updates, 'confirmed-tx-1'))).toBe(true)
    expect(t.calls.some((c) => c[0] === '/bin/sh' && c[1] === t.deps.scriptSource && c[2] === 'finalize' && c.includes('tx-1'))).toBe(true)
    expect(marker(t).pending).toBeUndefined()
    expect(existsSync(join(t.updates, '0.2.1'))).toBe(false)
  })

  it('a copy that is not the installed bundle (another copy sharing the data folder) never confirms and never starts the clock', async () => {
    const t = make({ helper: { recover: 'installed' }, realpath: '/Users/k/Other.app/Contents/MacOS/MC World Launcher' })
    const upd = new MacZipUpdater({ ...t.deps, currentVersion: '0.2.1' })
    withMarker(t, { pending })
    expect(await upd.startup()).toEqual({})
    await upd.confirmHealthy()
    expect(existsSync(join(t.updates, 'started-tx-1'))).toBe(false)
    expect(existsSync(join(t.updates, 'confirmed-tx-1'))).toBe(false)
    expect(marker(t).pending).toBeDefined()
  })

  it('the old version running while the journal says installed (other copy) → left alone', async () => {
    const t = make({ helper: { recover: 'installed' } })
    withMarker(t, { pending })
    expect(await t.updater.startup()).toEqual({})
    expect(marker(t).pending).toBeDefined()
  })

  it('confirmHealthy without a pending update does nothing', async () => {
    const t = make()
    await t.updater.confirmHealthy()
    expect(t.calls).toHaveLength(0)
  })
})
