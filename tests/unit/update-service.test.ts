import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UpdateBlockedError, UpdateService } from '../../src/main/update/UpdateService'
import type { PlatformUpdater, UpdateEntry, UpdateServiceDeps } from '../../src/main/update/UpdateService'
import { manualUpdater } from '../../src/main/update/manualUpdater'
import { ReleaseNotesHistory } from '../../src/main/update/releaseNotes'
import { reportUpdateCheck } from '../../src/main/update/reportCheck'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import type { GameState } from '../../src/shared/lifecycle'
import type { UpdateState } from '../../src/shared/update'

const FEED = 'https://example.test/feed'
const feedYml = (version: string) => `version: ${version}
files:
  - url: app.zip
    sha512: aaa
    size: 10
releaseDate: '2026-12-04T10:00:00.000Z'
`
const keys = generateKeyPairSync('ed25519')
const otherKeys = generateKeyPairSync('ed25519')
const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const manifestText = (version: string, over: Record<string, unknown> = {}) =>
  `${JSON.stringify({ schema: 1, product: 'mc-world-launcher', version, file: 'app.zip', size: 10, sha512: 'aaa', ...over })}\n`
const signedWith = (text: string, k = keys) => sign(null, Buffer.from(text), k.privateKey).toString('base64')
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

const history = [
  { version: '0.14.0', changes: ['Показываем, что изменилось.'] },
  { version: '0.13.0', changes: ['Ресурс-пак можно включить в настройках.'] },
  { version: '0.12.0', changes: ['Можно выбрать ресурс-пак.'] },
]

function setup(opts: {
  remote?: string
  current?: string
  inPlace?: boolean
  enabled?: boolean
  kind?: GameState['kind']
  notes?: 'valid' | 'tampered'
  platform?: 'mac' | 'windows'
  releaseHistory?: ReleaseNotesHistory
  reportCheck?: UpdateServiceDeps['reportCheck']
} = {}) {
  let manifest: 'ok' | 'missing' | 'other-key' | 'tampered' | 'other-file' = 'ok'
  let remote = opts.remote ?? '0.2.1'
  let kind: GameState['kind'] = opts.kind ?? 'idle'
  let net: 'ok' | 'down' | 'bad' = 'ok'
  const fetchImpl = vi.fn(async (url: string) => {
    if (net === 'down') throw new TypeError('fetch failed')
    const notes = JSON.stringify(history)
    if (url.endsWith('release-history.json')) return new Response(opts.notes === 'tampered' ? '[]' : notes)
    if (/update-manifest(-windows)?\.json(\.sig)?$/.test(url)) {
      if (manifest === 'missing') return new Response('', { status: 404 })
      const text = manifestText(remote, {
        ...(manifest === 'other-file' ? { file: 'evil.zip' } : {}),
        ...(opts.platform === 'windows' ? { sha256: 'a'.repeat(64) } : {}),
        ...(opts.notes ? { notesSha256: createHash('sha256').update(notes).digest('hex') } : {}),
      })
      const sig = signedWith(text, manifest === 'other-key' ? otherKeys : keys)
      const served = manifest === 'tampered' ? text.replace('"size":10', '"size":11') : text
      return new Response(url.endsWith('.sig') ? sig : served, { status: 200 })
    }
    return new Response(net === 'bad' ? 'version: [' : feedYml(remote), { status: 200 })
  }) as unknown as typeof fetch
  const updater = {
    ...(opts.platform ?? opts.notes ? { platform: opts.platform ?? ('mac' as const) } : {}),
    canUpdateInPlace: vi.fn(async () => opts.inPlace ?? true),
    pickFile: vi.fn((f) => f.files[0]),
    download: vi.fn(async (_e: UpdateEntry, onProgress: (p: number) => void) => { onProgress(10); onProgress(60.7); onProgress(100) }),
    apply: vi.fn(async () => undefined),
    startup: vi.fn<PlatformUpdater['startup']>(async () => ({})),
  } satisfies PlatformUpdater
  const quit = vi.fn()
  const svc = new UpdateService({
    enabled: opts.enabled ?? true, currentVersion: opts.current ?? '0.2.0', feedUrl: FEED, downloadPageUrl: 'https://dl.test/launcher',
    fetch: fetchImpl, publicKey, updater, gameKind: () => kind, quit, logger,
    ...(opts.releaseHistory ? { releaseHistory: opts.releaseHistory } : {}),
    ...(opts.reportCheck ? { reportCheck: opts.reportCheck } : {}),
  })
  const seen: UpdateState[] = []
  svc.subscribe((s) => seen.push(s))
  return { svc, updater, fetchImpl, feeds: () => (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).endsWith('latest-mac.yml')).length, quit, seen, setRemote: (v: string) => (remote = v), setNet: (n: typeof net) => (net = n), setManifest: (m: typeof manifest) => (manifest = m), setKind: (k: GameState['kind']) => (kind = k) }
}

beforeEach(() => { vi.useFakeTimers(); Object.values(logger).forEach((f) => f.mockClear()) })
afterEach(() => vi.useRealTimers())

describe('UpdateService: release notes', () => {
  it('offers every signed change in the update range and waits for an explicit restart', async () => {
    const t = setup({ notes: 'valid', current: '0.11.0', remote: '0.14.0' })
    await t.svc.check()
    expect(t.svc.state()).toMatchObject({ kind: 'ready', notes: history })
    await t.svc.applyOnQuit()
    expect(t.updater.apply).not.toHaveBeenCalled()
    await t.svc.apply()
    expect(t.updater.apply).toHaveBeenCalledWith({ relaunch: true })
  })

  it('shows verified notes for a manual update and keeps the normal update path if notes are altered', async () => {
    const manual = setup({ notes: 'valid', current: '0.13.0', remote: '0.14.0', inPlace: false })
    await manual.svc.check()
    expect(manual.svc.state()).toMatchObject({ kind: 'manual', notes: history.slice(0, 1) })
    const tampered = setup({ notes: 'tampered', current: '0.13.0', remote: '0.14.0' })
    await tampered.svc.check()
    expect(tampered.svc.state()).toEqual({ kind: 'ready', version: '0.14.0', canApplyNow: true })
    expect(logger.warn).toHaveBeenCalledWith('could not read the release notes', expect.anything())
  })

  it('uses the previous app version even on the first update with release notes, and remembers dismissal across starts', async () => {
    const store = new MemoryStore()
    const boot = () => setup({ current: '0.14.0', releaseHistory: new ReleaseNotesHistory(store, '0.14.0', history) })
    const first = boot()
    first.updater.startup.mockResolvedValueOnce({ previousVersion: '0.12.0' })
    const release = { version: '0.14.0', notes: history.slice(0, 2) }
    expect(await first.svc.whatsNew()).toEqual(release)
    const reopened = boot()
    expect(await reopened.svc.whatsNew()).toEqual(release)
    await reopened.svc.dismissWhatsNew()
    const next = boot()
    next.updater.startup.mockResolvedValueOnce({ previousVersion: '0.12.0' })
    expect(await next.svc.whatsNew()).toBeNull()
  })

  it('offers the verified notes of every skipped version for a Windows update', async () => {
    const t = setup({ notes: 'valid', platform: 'windows', current: '0.12.0', remote: '0.14.0' })
    await t.svc.check()
    expect(t.fetchImpl).toHaveBeenCalledWith(expect.stringContaining('update-manifest-windows.json'), expect.anything())
    expect(t.svc.state()).toMatchObject({ kind: 'ready', notes: history.slice(0, 2) })
  })

  it('after an install with no marker, compares with the version saved at the last start and shows one window for all skipped versions', async () => {
    const store = new MemoryStore()
    store.set('launcherReleaseNotes', { version: '0.11.0' })
    const t = setup({ current: '0.14.0', platform: 'windows', releaseHistory: new ReleaseNotesHistory(store, '0.14.0', history) })
    expect(await t.svc.whatsNew()).toEqual({ version: '0.14.0', notes: history })
    await t.svc.dismissWhatsNew()
    expect(await t.svc.whatsNew()).toBeNull()
  })

  it('shows only the current version when an old installer marker confirms the install but has no previous version', async () => {
    const t = setup({ current: '0.14.0', platform: 'windows', releaseHistory: new ReleaseNotesHistory(new MemoryStore(), '0.14.0', history) })
    t.updater.startup.mockResolvedValueOnce({ justInstalled: true })
    expect(await t.svc.whatsNew()).toEqual({ version: '0.14.0', notes: history.slice(0, 1) })
    await t.svc.dismissWhatsNew()
    expect(await t.svc.whatsNew()).toBeNull()
  })

  it('does not show changelog on a fresh install', async () => {
    const t = setup({ current: '0.14.0', releaseHistory: new ReleaseNotesHistory(new MemoryStore(), '0.14.0', history) })
    expect(await t.svc.whatsNew()).toBeNull()
  })
})

describe('UpdateService: versions', () => {
  it.each([
    ['mac', '0.23.2', '1.0.0'],
    ['windows', '0.23.2', '1.0.0'],
    ['mac', '1.0.0', '1.0.1'],
    ['windows', '1.0.0', '1.0.1'],
    ['mac', '1.0.1', '1.1.0'],
    ['windows', '1.0.1', '1.1.0'],
    ['mac', '1.1.0', '1.2.0'],
    ['windows', '1.1.0', '1.2.0'],
  ] as const)('on %s accepts a signed update from %s to %s', async (platform, current, remote) => {
    const t = setup({ platform, current, remote, notes: 'valid' })
    await t.svc.check()
    const suffix = platform === 'windows' ? '-windows' : ''
    for (const ext of ['.json', '.json.sig']) {
      expect(t.fetchImpl).toHaveBeenCalledWith(
        expect.stringContaining(`update-manifest${suffix}${ext}`), expect.anything(),
      )
    }
    expect(t.svc.state()).toEqual({ kind: 'ready', version: remote, canApplyNow: true })
    expect(t.updater.download).toHaveBeenCalledTimes(1)
  })

  it('newer → downloading with progress → ready', async () => {
    const t = setup()
    await t.svc.check()
    expect(t.seen.map((s) => s.kind)).toEqual(['checking', 'downloading', 'downloading', 'downloading', 'downloading', 'ready'])
    expect(t.seen.filter((s) => s.kind === 'downloading').map((s) => (s as { percent: number }).percent)).toEqual([0, 10, 60, 100])
    expect(t.svc.state()).toEqual({ kind: 'ready', version: '0.2.1', canApplyNow: true })
    expect(t.updater.download).toHaveBeenCalledTimes(1)
    expect(t.updater.download.mock.calls[0]?.[0]).toMatchObject({ version: '0.2.1', url: 'https://example.test/feed/app.zip', sha512: 'aaa', size: 10 })
  })

  it.each([['same', '0.2.0'], ['older', '0.1.0'], ['prerelease', '0.3.0-beta.1']])('%s version → idle, nothing downloaded', async (_n, remote) => {
    const t = setup({ remote })
    await t.svc.check()
    expect(t.svc.state()).toEqual({ kind: 'idle' })
    expect(t.updater.download).not.toHaveBeenCalled()
  })

  it('malformed feed and network failure → UPDATE_CHECK_FAILED, logged without query strings', async () => {
    const t = setup()
    t.setNet('bad')
    await t.svc.check()
    expect(t.svc.state()).toEqual({ kind: 'error', code: 'UPDATE_CHECK_FAILED' })
    t.setNet('down')
    await t.svc.check()
    expect(t.svc.state()).toEqual({ kind: 'error', code: 'UPDATE_CHECK_FAILED' })
    expect(logger.warn).toHaveBeenCalled()
  })

  it.each(['missing', 'other-key', 'tampered', 'other-file'] as const)('manifest %s → refused before anything is downloaded', async (kind) => {
    const t = setup()
    t.setManifest(kind)
    await t.svc.check()
    expect(t.svc.state()).toEqual({ kind: 'error', code: 'UPDATE_CHECK_FAILED' })
    expect(t.updater.download).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith('update refused: the signed manifest is missing or invalid', expect.anything())
  })

  it('the download uses the size and hash of the signed manifest', async () => {
    const t = setup()
    await t.svc.check()
    expect(t.updater.download.mock.calls[0]?.[0]).toMatchObject({ sha512: 'aaa', size: 10, version: '0.2.1' })
  })

  it('a download failure → UPDATE_DOWNLOAD_FAILED, and a later check can retry', async () => {
    const t = setup()
    t.updater.download.mockRejectedValueOnce(new Error('hash mismatch'))
    await t.svc.check()
    expect(t.svc.state()).toEqual({ kind: 'error', code: 'UPDATE_DOWNLOAD_FAILED' })
    await t.svc.check()
    expect(t.svc.state().kind).toBe('ready')
  })
})

describe('UpdateService: manual fallback', () => {
  it('cannot update in place → manual with the download page', async () => {
    const t = setup({ inPlace: false })
    await t.svc.check()
    expect(t.svc.state()).toEqual({ kind: 'manual', version: '0.2.1', url: 'https://dl.test/launcher' })
    expect(t.updater.download).not.toHaveBeenCalled()
  })

  it('the manual updater always says manual', async () => {
    const svc = new UpdateService({
      enabled: true, currentVersion: '0.2.0', feedUrl: FEED, downloadPageUrl: 'https://dl.test/launcher',
      fetch: (async () => new Response(feedYml('0.3.0'))) as unknown as typeof fetch, updater: manualUpdater, gameKind: () => 'idle', quit: vi.fn(), logger,
    })
    await svc.check()
    expect(svc.state()).toMatchObject({ kind: 'manual', version: '0.3.0' })
  })
})

describe('UpdateService: schedule', () => {
  it('first check after 15 s, then every 4 h', async () => {
    const t = setup()
    await t.svc.start()
    expect(t.feeds()).toBe(0)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(t.feeds()).toBe(0)
    await vi.advanceTimersByTimeAsync(2)
    expect(t.feeds()).toBe(1)
    t.svc.dispose()

    // a ready update stops further checks, so watch the timer with an up-to-date feed
    const u = setup({ remote: '0.2.0' })
    await u.svc.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(u.feeds()).toBe(1)
    await vi.advanceTimersByTimeAsync(4 * 3600_000 - 15_000 - 1000)
    expect(u.feeds()).toBe(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(u.feeds()).toBe(2)
    u.svc.dispose()
    await vi.advanceTimersByTimeAsync(5 * 3600_000)
    expect(u.feeds()).toBe(2)
  })

  it('a failed check is retried at the next interval', async () => {
    const t = setup({ remote: '0.2.0' })
    t.setNet('down')
    await t.svc.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(t.svc.state()).toEqual({ kind: 'error', code: 'UPDATE_CHECK_FAILED' })
    t.setNet('ok')
    await vi.advanceTimersByTimeAsync(4 * 3600_000)
    expect(t.svc.state()).toEqual({ kind: 'idle' })
    t.svc.dispose()
  })

  it('nothing runs when the app is not packaged', async () => {
    const reportCheck = vi.fn(async () => {})
    const t = setup({ enabled: false, reportCheck })
    await t.svc.start()
    await vi.advanceTimersByTimeAsync(10 * 3600_000)
    await t.svc.check()
    expect(t.feeds()).toBe(0)
    expect(t.updater.startup).not.toHaveBeenCalled()
    expect(reportCheck).not.toHaveBeenCalled()
    expect(t.svc.state()).toEqual({ kind: 'idle' })
  })

  it('does not run two checks at once', async () => {
    const t = setup()
    await Promise.all([t.svc.check(), t.svc.check()])
    expect(t.feeds()).toBe(1)
  })
})

describe('UpdateService: update check reports', () => {
  it('reports the first check and each periodic cycle, even if a player checks several times', async () => {
    const reportCheck = vi.fn(async () => {})
    const t = setup({ remote: '0.2.0', reportCheck })
    await t.svc.start()
    expect(reportCheck).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reportCheck).toHaveBeenCalledExactlyOnceWith('0.2.0', expect.any(AbortSignal))
    await Promise.all([t.svc.check(), t.svc.check()])
    await t.svc.check()
    expect(reportCheck).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4 * 3600_000 - 15_000)
    expect(reportCheck).toHaveBeenCalledTimes(2)
    expect(t.feeds()).toBe(4)
    t.svc.dispose()
  })

  it.each(['pending', 'network', 'server', 'settings'] as const)('installs a signed update when reporting is %s', async (failure) => {
    const store = new MemoryStore()
    if (failure === 'settings') vi.spyOn(store, 'set').mockImplementation(() => { throw new Error('disk error') })
    const send = vi.fn<typeof fetch>(async () => {
      if (failure === 'network') throw new TypeError('fetch failed')
      if (failure === 'server') return new Response('unavailable', { status: 503 })
      return new Promise(() => {})
    })
    const reportCheck = vi.fn((version: string, signal: AbortSignal) => reportUpdateCheck(store, 'darwin', version, signal, send))
    const t = setup({ reportCheck })
    await t.svc.check()
    expect(reportCheck).toHaveBeenCalledOnce()
    expect(t.updater.download).toHaveBeenCalledOnce()
    expect(t.svc.state().kind).toBe('ready')
    await t.svc.apply()
    expect(t.updater.apply).toHaveBeenCalledWith({ relaunch: true })
    expect(t.quit).toHaveBeenCalledOnce()
    t.svc.dispose()
  })
})

describe('UpdateService: canApplyNow', () => {
  const kinds: [GameState['kind'], boolean][] = [
    ['idle', true], ['checking', true], ['running', true], ['error', true],
    ['installing', false], ['launching', false], ['stopping', false],
  ]
  it.each(kinds)('controller %s → canApplyNow %s', async (kind, expected) => {
    const t = setup({ kind })
    await t.svc.check()
    expect(t.svc.state()).toMatchObject({ kind: 'ready', canApplyNow: expected })
  })

  it('follows the controller after the update is ready', async () => {
    const t = setup({ kind: 'installing' })
    await t.svc.check()
    expect(t.svc.state()).toMatchObject({ canApplyNow: false })
    t.setKind('idle')
    t.svc.notifyGameState()
    expect(t.svc.state()).toMatchObject({ canApplyNow: true })
  })
})

describe('UpdateService: apply', () => {
  it('apply hands over with relaunch and quits', async () => {
    const t = setup()
    await t.svc.check()
    await t.svc.apply()
    expect(t.updater.apply).toHaveBeenCalledWith({ relaunch: true })
    expect(t.quit).toHaveBeenCalledTimes(1)
  })

  it('apply with nothing ready rejects and does not quit', async () => {
    const t = setup()
    await expect(t.svc.apply()).rejects.toThrow()
    expect(t.quit).not.toHaveBeenCalled()
  })

  it('applyOnQuit installs without relaunch and without quitting by itself; only once', async () => {
    const t = setup()
    await t.svc.check()
    await t.svc.applyOnQuit()
    await t.svc.applyOnQuit()
    expect(t.updater.apply).toHaveBeenCalledTimes(1)
    expect(t.updater.apply).toHaveBeenCalledWith({ relaunch: false })
    expect(t.quit).not.toHaveBeenCalled()
  })

  it('applyOnQuit does nothing without a ready update', async () => {
    const t = setup()
    await t.svc.applyOnQuit()
    expect(t.updater.apply).not.toHaveBeenCalled()
  })

  it('a failing handover → UPDATE_APPLY_FAILED, no quit', async () => {
    const t = setup()
    await t.svc.check()
    t.updater.apply.mockRejectedValueOnce(new Error('cannot spawn'))
    await expect(t.svc.apply()).rejects.toThrow('cannot spawn')
    expect(t.svc.state()).toEqual({ kind: 'error', code: 'UPDATE_APPLY_FAILED' })
    expect(t.quit).not.toHaveBeenCalled()
  })
})

describe('UpdateService: hot checks in main', () => {
  it('apply while the game is installing/launching/stopping is refused even if the button was stale', async () => {
    for (const kind of ['installing', 'launching', 'stopping'] as const) {
      const t = setup()
      await t.svc.check()
      t.setKind(kind) // the controller moved on; notifyGameState was never called
      await expect(t.svc.apply()).rejects.toThrow('busy')
      expect(t.updater.apply).not.toHaveBeenCalled()
      expect(t.quit).not.toHaveBeenCalled()
      expect(t.svc.isApplying()).toBe(false)
      expect(t.svc.state().kind).toBe('ready')
    }
  })

  it('applyOnQuit does nothing while an install runs (the close guard may still cancel the quit)', async () => {
    const t = setup()
    await t.svc.check()
    t.setKind('installing')
    await t.svc.applyOnQuit()
    expect(t.updater.apply).not.toHaveBeenCalled()
  })

  it('a running game does not block the update', async () => {
    const t = setup({ kind: 'running' })
    await t.svc.check()
    await t.svc.apply()
    expect(t.updater.apply).toHaveBeenCalledWith({ relaunch: true })
  })

  it('isApplying is true from the handoff on, so the window can be fenced', async () => {
    const t = setup()
    await t.svc.check()
    let during = false
    t.updater.apply.mockImplementationOnce(async () => { during = t.svc.isApplying() })
    await t.svc.apply()
    expect(during).toBe(true)
    expect(t.svc.isApplying()).toBe(true)
  })

  it('an install that became impossible after staging falls back to the manual download and keeps the old version usable', async () => {
    const t = setup()
    await t.svc.check()
    t.updater.apply.mockRejectedValueOnce(new UpdateBlockedError('the folder is not writable'))
    await expect(t.svc.apply()).rejects.toBeInstanceOf(UpdateBlockedError)
    expect(t.svc.state()).toEqual({ kind: 'manual', version: '0.2.1', url: 'https://dl.test/launcher' })
    expect(t.quit).not.toHaveBeenCalled()
    expect(t.svc.hasReady()).toBe(false)
  })

  it('confirmHealthy reaches the platform updater and never throws', async () => {
    const t = setup()
    const confirm = vi.fn(async () => { throw new Error('disk') })
    ;(t.updater as PlatformUpdater).confirmHealthy = confirm
    await expect(t.svc.confirmHealthy()).resolves.toBeUndefined()
    expect(confirm).toHaveBeenCalledTimes(1)
  })
})

describe('UpdateService: rollback memory', () => {
  it('a rolled-back previous update shows the error at start; a second failure stops automatic retries', async () => {
    const t = setup()
    t.updater.startup.mockResolvedValue({ failed: { version: '0.2.1', attempts: 2 } })
    await t.svc.start()
    expect(t.svc.state()).toEqual({ kind: 'error', code: 'UPDATE_APPLY_FAILED' })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(t.updater.download).not.toHaveBeenCalled()
    expect(t.svc.state()).toEqual({ kind: 'error', code: 'UPDATE_APPLY_FAILED' })
    await t.svc.check() // the player asks: it tries again
    expect(t.updater.download).toHaveBeenCalledTimes(1)
    t.svc.dispose()
  })

  it('after one rollback it retries once by itself', async () => {
    const t = setup()
    t.updater.startup.mockResolvedValue({ failed: { version: '0.2.1', attempts: 1 } })
    await t.svc.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(t.updater.download).toHaveBeenCalledTimes(1)
    t.svc.dispose()
  })
})
