import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BUNDLE_ID, MacZipUpdater, bundleOf, inPlaceBlocker } from '../../src/main/update/macZipUpdater'
import type { Exec } from '../../src/main/update/macZipUpdater'
import type { UpdateEntry } from '../../src/main/update/UpdateService'

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const body = Buffer.from('pretend this is a zip')
const sha = createHash('sha512').update(body).digest('base64')
const entry = (over: Partial<UpdateEntry> = {}): UpdateEntry => ({ version: '0.2.1', url: 'https://example.test/app.zip', sha512: sha, size: body.length, ...over })

describe('bundleOf / inPlaceBlocker', () => {
  const ok = async () => true
  it('finds the bundle containing the executable', () => {
    expect(bundleOf('/Applications/MC World Launcher.app/Contents/MacOS/MC World Launcher')).toBe('/Applications/MC World Launcher.app')
    expect(bundleOf('/usr/local/bin/node')).toBeUndefined()
  })

  it('allows a writable bundle in a writable folder', async () => {
    expect(await inPlaceBlocker('/Applications/X.app', ok)).toBeUndefined()
  })

  it.each([
    ['not a bundle', undefined, ok, /not running from an app bundle/],
    ['translocated', '/private/var/folders/ab/T/AppTranslocation/1234/d/X.app', ok, /translocated/],
    ['dmg volume', '/Volumes/MC World Launcher 0.2.0/X.app', ok, /disk image or volume/],
    ['bundle not writable', '/Applications/X.app', async (p: string) => p !== '/Applications/X.app', /bundle is not writable/],
    ['folder not writable', '/Applications/X.app', async (p: string) => p !== '/Applications', /folder containing the app is not writable/],
  ])('refuses: %s', async (_n, bundle, canWrite, message) => {
    expect(await inPlaceBlocker(bundle, canWrite)).toMatch(message)
  })
})

function make(opts: { exec?: Partial<Record<string, string | Error>>; chunks?: Buffer[]; status?: number; archs?: string } = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'mcwl-upd-'))
  const calls: string[][] = []
  const plist: Record<string, string> = { CFBundleIdentifier: BUNDLE_ID, CFBundleShortVersionString: '0.2.1', CFBundleExecutable: 'MC World Launcher' }
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args])
    if (file.endsWith('ditto')) {
      mkdirSync(join(args[3]!, 'MC World Launcher.app', 'Contents'), { recursive: true })
      return { stdout: '' }
    }
    if (file.endsWith('codesign')) {
      const r = opts.exec?.['codesign']
      if (r instanceof Error) throw r
      return { stdout: '' }
    }
    if (file.endsWith('plutil')) {
      const key = args[1]!
      const r = opts.exec?.[key]
      if (r instanceof Error) throw r
      return { stdout: `${r ?? plist[key]}\n` }
    }
    if (file.endsWith('lipo')) return { stdout: `${opts.archs ?? 'x86_64 arm64'}\n` }
    throw new Error(`unexpected ${file}`)
  }
  const chunks = opts.chunks ?? [body]
  const fetchImpl = (async () => new Response(new Blob(chunks), { status: opts.status ?? 200 })) as unknown as typeof fetch
  const spawned: string[][] = []
  const scriptSource = join(userData, 'src.sh')
  writeFileSync(scriptSource, '#!/bin/sh\n')
  const updater = new MacZipUpdater({
    execPath: '/Applications/MC World Launcher.app/Contents/MacOS/MC World Launcher',
    userDataDir: userData, currentVersion: '0.2.0', arch: 'arm64', pid: 4242, scriptSource, logger, fetch: fetchImpl, exec,
    access: async () => undefined, spawnDetached: (f, a) => void spawned.push([f, ...a]),
  })
  return { updater, userData, calls, spawned }
}

describe('MacZipUpdater.download', () => {
  it('downloads, verifies size and SHA-512, extracts with ditto and checks the bundle', async () => {
    const t = make()
    const progress: number[] = []
    await t.updater.download(entry(), (p) => progress.push(p), new AbortController().signal)
    expect(progress.at(-1)).toBe(100)
    expect(t.calls.map((c) => c[0]!.split('/').pop())).toEqual(['ditto', 'codesign', 'plutil', 'plutil', 'plutil', 'lipo'])
    expect(t.calls[0]).toEqual(['/usr/bin/ditto', '-x', '-k', join(t.userData, 'updates', '0.2.1', 'update.zip'), join(t.userData, 'updates', '0.2.1', 'extracted')])
    expect(t.calls[1]!.slice(0, 4)).toEqual(['/usr/bin/codesign', '--verify', '--deep', '--strict'])
  })

  it('SHA-512 mismatch → throws and deletes the staging folder', async () => {
    const t = make()
    await expect(t.updater.download(entry({ sha512: createHash('sha512').update('x').digest('base64') }), () => undefined, new AbortController().signal)).rejects.toThrow('SHA-512')
    expect(existsSync(join(t.userData, 'updates', '0.2.1'))).toBe(false)
    expect(t.calls).toHaveLength(0)
  })

  it('size mismatch and oversize downloads are rejected', async () => {
    await expect(make().updater.download(entry({ size: body.length + 1 }), () => undefined, new AbortController().signal)).rejects.toThrow('size mismatch')
    await expect(make().updater.download(entry({ size: body.length - 1 }), () => undefined, new AbortController().signal)).rejects.toThrow('larger than announced')
  })

  it('HTTP errors are rejected', async () => {
    await expect(make({ status: 404 }).updater.download(entry(), () => undefined, new AbortController().signal)).rejects.toThrow('404')
  })

  it('an aborted download throws', async () => {
    const ac = new AbortController()
    ac.abort()
    const t = make()
    const aborting = (async (_u: string, init: RequestInit) => { init.signal?.throwIfAborted(); return new Response(body) }) as unknown as typeof fetch
    const u = new MacZipUpdater({ execPath: '/A.app/Contents/MacOS/x', userDataDir: t.userData, currentVersion: '0.2.0', arch: 'arm64', pid: 1, scriptSource: '', logger, fetch: aborting })
    await expect(u.download(entry(), () => undefined, ac.signal)).rejects.toThrow()
  })

  it('wrong bundle id → rejected and cleaned', async () => {
    const t = make({ exec: { CFBundleIdentifier: 'com.evil.app' } })
    await expect(t.updater.download(entry(), () => undefined, new AbortController().signal)).rejects.toThrow('unexpected bundle id')
    expect(existsSync(join(t.userData, 'updates', '0.2.1'))).toBe(false)
  })

  it('wrong version → rejected', async () => {
    const t = make({ exec: { CFBundleShortVersionString: '0.2.9' } })
    await expect(t.updater.download(entry(), () => undefined, new AbortController().signal)).rejects.toThrow('unexpected version')
  })

  it('missing architecture → rejected', async () => {
    const t = make({ archs: 'x86_64' })
    await expect(t.updater.download(entry(), () => undefined, new AbortController().signal)).rejects.toThrow('no arm64 code')
  })

  it('invalid signature → rejected', async () => {
    const t = make({ exec: { codesign: new Error('invalid signature') } })
    await expect(t.updater.download(entry(), () => undefined, new AbortController().signal)).rejects.toThrow('invalid signature')
  })
})

describe('MacZipUpdater.apply and startup', () => {
  it('apply copies the script, records the attempt and starts it detached with fixed arguments', async () => {
    const t = make()
    await t.updater.download(entry(), () => undefined, new AbortController().signal)
    await t.updater.apply({ relaunch: true })
    const [file, ...args] = t.spawned[0]!
    expect(file).toBe('/bin/sh')
    expect(args).toEqual([
      join(t.userData, 'updates', 'apply.sh'), '4242', '/Applications/MC World Launcher.app',
      join(t.userData, 'updates', '0.2.1', 'extracted', 'MC World Launcher.app'),
      join(t.userData, 'updates', 'previous'), join(t.userData, 'logs', 'update.log'), '1', '1',
    ])
    expect(readFileSync(join(t.userData, 'updates', 'apply.sh'), 'utf8')).toContain('#!/bin/sh')
    expect(JSON.parse(readFileSync(join(t.userData, 'updates', 'state.json'), 'utf8'))).toEqual({ pending: { from: '0.2.0', to: '0.2.1' } })
  })

  it('apply with nothing staged throws', async () => {
    await expect(make().updater.apply({ relaunch: false })).rejects.toThrow('nothing is staged')
  })

  it('startup after a successful update logs it and deletes previous/ and the download', async () => {
    const t = make()
    const dir = join(t.userData, 'updates')
    mkdirSync(join(dir, 'previous'), { recursive: true })
    mkdirSync(join(dir, '0.2.1'), { recursive: true })
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ pending: { from: '0.2.0', to: '0.2.0' } }))
    // running version equals the target: that is the "applied" case
    expect(await t.updater.startup()).toEqual({})
    expect(logger.info).toHaveBeenCalledWith('update applied 0.2.0 → 0.2.0')
    expect(existsSync(join(dir, 'previous'))).toBe(false)
    expect(readFileSync(join(t.userData, 'logs', 'update.log'), 'utf8')).toContain('update applied 0.2.0 → 0.2.0')
  })

  it('startup after a rollback reports the failed version; the second rollback counts attempts', async () => {
    const t = make()
    const dir = join(t.userData, 'updates')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ pending: { from: '0.2.0', to: '0.2.1' } }))
    expect(await t.updater.startup()).toEqual({ failed: { version: '0.2.1', attempts: 1 } })
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ pending: { from: '0.2.0', to: '0.2.1' }, failed: { version: '0.2.1', attempts: 1 } }))
    expect(await t.updater.startup()).toEqual({ failed: { version: '0.2.1', attempts: 2 } })
    // later starts still know, until the app is newer
    expect(await t.updater.startup()).toEqual({ failed: { version: '0.2.1', attempts: 2 } })
    expect(readdirSync(dir)).toContain('state.json')
  })

  it('startup with no marker does nothing', async () => {
    expect(await make().updater.startup()).toEqual({})
  })
})
