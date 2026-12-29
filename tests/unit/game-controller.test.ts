import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GameControllerImpl } from '../../src/core/GameController'
import { BrokenMod } from '../../src/core/services/BrokenMod'
import { LauncherError } from '../../src/shared/errors'
import type { GameState } from '../../src/shared/lifecycle'
import { FakeDiagnostics, FakeHandle, FakeInstallation, FakeJava, FakeLaunch, FakeSession, FakeSettings } from '../helpers/fakeServices'
import { spyLogger } from '../helpers/testDeps'

let settings: FakeSettings, installation: FakeInstallation, java: FakeJava, launch: FakeLaunch, session: FakeSession, diagnostics: FakeDiagnostics
let seen: GameState[]

function make(opts: { fakeError?: 'DISK_FULL' | 'GAME_CRASHED' } = {}) {
  settings = new FakeSettings(); installation = new FakeInstallation(); java = new FakeJava(); launch = new FakeLaunch()
  session = new FakeSession(); diagnostics = new FakeDiagnostics()
  const c = new GameControllerImpl({ settings, installation, java, launch, session, diagnostics, logger: spyLogger(), clock: { now: () => 1234 }, ...opts })
  seen = []
  c.subscribe((s) => seen.push(s))
  return c
}
/** Compact trace of the states a flow went through, collapsing repeats. */
const trace = (): string[] => {
  const out: string[] = []
  for (const s of seen) {
    const label = s.kind === 'installing' ? `installing(${s.step})` : s.kind === 'idle' ? `idle(${s.install})` : s.kind === 'error' ? `error(${s.error.code})` : s.kind
    if (out.at(-1) !== label) out.push(label)
  }
  return out
}
const ready = async (c: GameControllerImpl) => { await c.refresh(); await c.settled() }

beforeEach(() => make())

describe('GameController', () => {
  it('installs and launches the exact seeded release with an offline player, independent of the selected version', async () => {
    const c = make()
    session.nickname = null
    const install = vi.spyOn(installation, 'install')
    const world = { seed: '-4214222208109204676', version: '26.3' }
    await c.playSeedWorld(world)
    await expect(c.playSeedWorld(world)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await c.settled()
    expect(install.mock.calls[0]?.[0]).toBe('26.3')
    expect(launch.requests).toMatchObject([{ versionId: '26.3', seedWorld: world, session: { name: 'Player', userType: 'legacy' } }])
    expect(settings.get().selectedVersion).toBe('1.21.1')
    expect(c.state()).toMatchObject({ kind: 'running', seedWorld: true })
  })

  it('rejects a version outside the seed world support list before installation', async () => {
    const c = make()
    await expect(c.playSeedWorld({ seed: '0', version: '1.21.1' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(installation.installCalls).toBe(0)
    expect(launch.requests).toEqual([])
  })

  it('refresh diagnoses the selected version (checking → idle with the real status)', async () => {
    const c = make()
    await ready(c)
    expect(c.state()).toEqual({ kind: 'idle', install: 'missing' })
    installation.state = 'installed'; java.installed = true
    await ready(c)
    expect(c.state()).toEqual({ kind: 'idle', install: 'installed' })
  })

  it('game installed but Java missing is reported as partial', async () => {
    const c = make()
    installation.state = 'installed'
    await ready(c)
    expect(c.state()).toEqual({ kind: 'idle', install: 'partial' })
  })

  it('primary() on a missing install: installing(java) → installing(game) → checking → launching → running', async () => {
    const c = make()
    await ready(c)
    seen = []
    await c.primary()
    await c.settled()
    expect(trace()).toEqual(['installing(java)', 'installing(game)', 'checking', 'launching', 'running'])
    expect(c.state()).toMatchObject({ kind: 'running', pid: 4242, startedAt: 1234 })
    expect(launch.startCalls).toBe(1)
    expect(diagnostics.started).toEqual(['1.21.1'])
  })

  it('primary() twice quickly starts one install; the second call is rejected with ALREADY_RUNNING', async () => {
    const c = make()
    await ready(c)
    let release!: () => void
    installation.gate = new Promise<void>((r) => (release = r))
    await c.primary()
    await expect(c.primary()).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    release()
    await c.settled()
    expect(installation.installCalls).toBe(1)
    expect(c.state().kind).toBe('running')
  })

  it('cancel mid-install → idle{partial}; a retry resumes and plays', async () => {
    const c = make()
    await ready(c)
    installation.gate = new Promise<void>(() => undefined) // never released
    await c.primary()
    await new Promise((r) => setTimeout(r, 10))
    expect(c.state().kind).toBe('installing')
    c.cancel()
    await c.settled()
    expect(c.state()).toEqual({ kind: 'idle', install: 'partial' })
    installation.gate = undefined
    await c.primary()
    await c.settled()
    expect(c.state().kind).toBe('running')
    expect(installation.installCalls).toBe(2)
  })

  it('cancel outside installing does nothing', async () => {
    const c = make()
    await ready(c)
    c.cancel()
    expect(c.state()).toEqual({ kind: 'idle', install: 'missing' })
  })

  it('no valid nickname → error{NICKNAME_REQUIRED} before anything is downloaded', async () => {
    const c = make()
    session.nickname = null
    await ready(c)
    await c.primary()
    await c.settled()
    expect(c.state()).toMatchObject({ kind: 'error', retry: 'play', error: { code: 'NICKNAME_REQUIRED' } })
    expect(installation.installCalls).toBe(0)
    session.nickname = 'Steve'
    await c.retry()
    await c.settled()
    expect(c.state().kind).toBe('running')
  })

  it('game exit 1 → error{GAME_CRASHED}; retry plays again', async () => {
    const c = make()
    installation.state = 'installed'; java.installed = true
    await ready(c)
    await c.primary(); await c.settled()
    launch.handle.exit(1)
    expect(c.state()).toMatchObject({ kind: 'error', retry: 'play', error: { code: 'GAME_CRASHED', params: { code: 1 } } })
    launch.handle = new (launch.handle.constructor as new () => typeof launch.handle)()
    await c.retry(); await c.settled()
    expect(c.state().kind).toBe('running')
  })

  it('stop() → stopping → idle{installed}', async () => {
    const c = make()
    installation.state = 'installed'; java.installed = true
    await ready(c)
    await c.primary(); await c.settled()
    seen = []
    await c.stop()
    expect(trace()).toEqual(['stopping', 'idle(installed)'])
    expect(launch.handle.kills).toEqual(['SIGTERM'])
  })

  it('stop() when nothing runs is a no-op', async () => {
    const c = make()
    await ready(c)
    await c.stop()
    expect(c.state().kind).toBe('idle')
  })

  it('game output goes to diagnostics', async () => {
    const c = make()
    installation.state = 'installed'; java.installed = true
    await ready(c)
    await c.primary(); await c.settled()
    launch.handle.say('hello'); launch.handle.say('oops', 'stderr')
    expect(diagnostics.lines).toEqual(['stdout:hello', 'stderr:oops'])
  })

  it('install failures: network → error{NETWORK_OFFLINE, retry play}; INSTALL via install() uses retry install', async () => {
    const c = make()
    await ready(c)
    installation.failWith = Object.assign(new Error('x'), { code: 'ENOTFOUND' })
    await c.primary(); await c.settled()
    expect(c.state()).toMatchObject({ kind: 'error', retry: 'play', error: { code: 'NETWORK_OFFLINE' } })
    installation.failWith = undefined
    await c.retry(); await c.settled()
    expect(c.state().kind).toBe('running')

    const c2 = make()
    await ready(c2)
    installation.failWith = new LauncherError('DISK_FULL')
    await c2.install(); await c2.settled()
    expect(c2.state()).toMatchObject({ kind: 'error', retry: 'install', error: { code: 'DISK_FULL' } })
  })

  it('Java download failure is reported with its code', async () => {
    const c = make()
    await ready(c)
    java.failEnsure = new LauncherError('JAVA_DOWNLOAD_FAILED')
    await c.primary(); await c.settled()
    expect(c.state()).toMatchObject({ kind: 'error', error: { code: 'JAVA_DOWNLOAD_FAILED' } })
    expect(installation.installCalls).toBe(0)
  })

  it('launch failure → error{LAUNCH_FAILED}', async () => {
    const c = make()
    installation.state = 'installed'; java.installed = true
    await ready(c)
    launch.failStart = new LauncherError('LAUNCH_FAILED')
    await c.primary(); await c.settled()
    expect(c.state()).toMatchObject({ kind: 'error', retry: 'play', error: { code: 'LAUNCH_FAILED' } })
  })

  it('a custom Java problem surfaces at launch with its own code', async () => {
    const c = make()
    installation.state = 'installed'; java.installed = true
    await ready(c)
    java.ensure = async () => { throw new LauncherError('JAVA_WRONG_VERSION', { params: { required: 21, found: 17 } }) }
    await c.primary(); await c.settled()
    expect(c.state()).toMatchObject({ kind: 'error', error: { code: 'JAVA_WRONG_VERSION', params: { required: 21, found: 17 } } })
  })

  it('a failed check can be retried', async () => {
    const c = make()
    installation.status = async () => { throw Object.assign(new Error('x'), { code: 'EACCES' }) }
    await ready(c)
    expect(c.state()).toMatchObject({ kind: 'error', retry: 'check', error: { code: 'PERMISSION_DENIED' } })
    installation.status = async () => 'installed'; java.installed = true
    await c.retry(); await c.settled()
    expect(c.state()).toEqual({ kind: 'idle', install: 'installed' })
  })

  it('re-checks when the selected version or the game dir changes, not for other settings', async () => {
    const c = make()
    await ready(c)
    seen = []
    settings.update({ memoryMb: 2048 })
    await c.settled()
    expect(seen).toEqual([])
    installation.state = 'installed'; java.installed = true
    settings.update({ gameDir: '/other' })
    await c.settled()
    expect(c.state()).toEqual({ kind: 'idle', install: 'installed' })
    expect(trace()[0]).toBe('checking')
  })

  it('install() while the game runs is rejected', async () => {
    const c = make()
    installation.state = 'installed'; java.installed = true
    await ready(c)
    await c.primary(); await c.settled()
    await expect(c.install()).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    expect(c.state().kind).toBe('running')
  })

  it('dev fake error fails the next primary() once with realistic params', async () => {
    const c = make({ fakeError: 'GAME_CRASHED' })
    installation.state = 'installed'; java.installed = true
    await ready(c)
    await c.primary()
    expect(c.state()).toMatchObject({ kind: 'error', retry: 'play', error: { code: 'GAME_CRASHED', params: { code: 1 } } })
    await c.primary(); await c.settled()
    expect(c.state().kind).toBe('running')
  })

  it('subscribers are not called for ignored events and can unsubscribe', async () => {
    const c = make()
    let n = 0
    const off = c.subscribe(() => n++)
    await c.refresh(); await c.settled()
    const after = n
    off()
    await c.refresh(); await c.settled()
    expect(n).toBe(after)
  })

  describe('races (review findings 5 and 6)', () => {
    it('a check that finished for the OLD game folder is discarded and repeated for the new one', async () => {
      const c = make()
      const byDir: Record<string, 'installed' | 'missing'> = { '/g': 'installed', '/new-empty': 'missing' }
      let releaseFirst!: () => void
      let calls = 0
      java.installed = true
      installation.status = async () => {
        const dir = settings.value.gameDir
        calls++
        if (calls === 1) await new Promise<void>((r) => (releaseFirst = r)) // the first check is still reading the old folder
        return byDir[dir] ?? 'missing'
      }
      await c.refresh()
      settings.update({ gameDir: '/new-empty' }) // the player picks a new, empty folder while the check runs
      releaseFirst()
      await c.settled()
      expect(c.state()).toEqual({ kind: 'idle', install: 'missing' }) // not the stale "installed" of /g
      expect(calls).toBe(2)
    })

    it('a stale error from the old folder does not win either', async () => {
      const c = make()
      let release!: () => void
      let calls = 0
      installation.status = async () => {
        calls++
        if (calls === 1) { await new Promise<void>((r) => (release = r)); throw Object.assign(new Error('x'), { code: 'EACCES' }) }
        return 'installed'
      }
      java.installed = true
      await c.refresh()
      settings.update({ selectedVersion: '1.20.4' })
      release()
      await c.settled()
      expect(c.state()).toEqual({ kind: 'idle', install: 'installed' })
    })

    it('Play re-verifies the installation first: files that vanished since the last check are not launched', async () => {
      const c = make()
      installation.state = 'installed'; java.installed = true
      await ready(c)
      expect(c.state()).toEqual({ kind: 'idle', install: 'installed' })
      installation.state = 'partial' // the folder was changed behind the launcher's back
      await c.primary(); await c.settled()
      expect(launch.startCalls).toBe(0)
      expect(c.state()).toMatchObject({ kind: 'error', retry: 'play', error: { code: 'INSTALL_INCOMPLETE' } })
      await c.retry(); await c.settled() // retry re-checks, installs what is missing, then plays
      expect(installation.installCalls).toBe(1)
      expect(c.state().kind).toBe('running')
    })

    it('cancel wins even when the installer finishes successfully at the same moment: no automatic launch', async () => {
      const c = make()
      await ready(c)
      let release!: () => void
      installation.install = async () => {
        await new Promise<void>((r) => (release = r))
        installation.state = 'installed' // completes normally although cancel() was called
      }
      await c.primary()
      await new Promise((r) => setTimeout(r, 10))
      expect(c.state().kind).toBe('installing')
      c.cancel()
      release()
      await c.settled()
      expect(launch.startCalls).toBe(0)
      expect(c.state()).toEqual({ kind: 'idle', install: 'installed' })
    })
  })
})

describe('GameController: MC-World servers', () => {
  const server = { id: 'survival', name: 'MC', address: 'play.mc-world.example', port: null, version: '26.3', status: 'online' as const, players: null }
  function withServers(sync: () => Promise<void> = async () => undefined, versionAvailable?: (id: string) => Promise<boolean>) {
    settings = new FakeSettings(); installation = new FakeInstallation(); java = new FakeJava(); launch = new FakeLaunch()
    session = new FakeSession(); diagnostics = new FakeDiagnostics()
    installation.state = 'installed'; java.installed = true
    const logger = spyLogger()
    const syncGameDir = vi.fn(sync)
    const c = new GameControllerImpl({
      settings, installation, java, launch, session, diagnostics, logger, clock: { now: () => 1 },
      servers: { find: (id) => (id === server.id ? server : undefined), syncGameDir },
      versionAvailable,
    })
    seen = []
    c.subscribe((s) => seen.push(s))
    return { c, syncGameDir, logger }
  }

  it('playOnServer launches straight into the server (default port filled in) after writing servers.dat', async () => {
    const { c, syncGameDir } = withServers()
    await ready(c)
    await c.playOnServer('survival')
    await c.settled()
    expect(c.state().kind).toBe('running')
    expect(syncGameDir).toHaveBeenCalledTimes(1)
    expect(launch.requests[0]!.server).toEqual({ host: 'play.mc-world.example', port: 25565 })
  })

  it('plain Play also updates servers.dat but joins nothing, even after a server launch', async () => {
    const { c, syncGameDir } = withServers()
    await ready(c)
    await c.playOnServer('survival'); await c.settled()
    await c.stop(); await c.settled()
    await c.primary(); await c.settled()
    expect(syncGameDir).toHaveBeenCalledTimes(2)
    expect(launch.requests[1]!.server).toBeUndefined()
  })

  it('playAt joins an address on its version, tells where, and leaves the selected version alone', async () => {
    const { c } = withServers(undefined, async (id) => id === '1.21.11')
    await ready(c)
    const target = { host: 'play.example.com', port: 25570 }
    await expect(c.playAt(target, '1.0')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await c.playAt(target, '1.21.11'); await c.settled()
    expect(launch.requests).toMatchObject([{ versionId: '1.21.11', server: target }])
    expect(c.joinTarget()).toEqual(target)
    expect(settings.get().selectedVersion).toBe('1.21.1')
    await expect(c.playAt(target, '1.21.11')).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
  })

  it('playAt is not lost when it comes during a check: the window gets the focus while the mods are downloaded', async () => {
    const { c } = withServers()
    await ready(c)
    await c.refresh()
    expect(c.state()).toMatchObject({ kind: 'checking', thenPlay: false })
    await c.playAt({ host: 'play.example.com', port: 25570 }, '1.21.1'); await c.settled()
    expect(c.state().kind).toBe('running')
    expect(launch.startCalls).toBe(1)
  })

  it('an unknown server id is refused without starting anything', async () => {
    const { c } = withServers()
    await ready(c)
    await expect(c.playOnServer('nope')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(launch.startCalls).toBe(0)
  })

  it('a broken servers.dat never stops the game from starting', async () => {
    const { c, logger } = withServers(async () => { throw new Error('bad nbt') })
    await ready(c)
    await c.playOnServer('survival'); await c.settled()
    expect(c.state().kind).toBe('running')
    expect(logger.entries.some((e) => e.msg === 'could not update servers.dat')).toBe(true)
  })

  it("starts the server's version (installing it first) without changing the selected version", async () => {
    const { c } = withServers(undefined, async (id) => id === '26.3')
    installation.state = 'missing'
    await ready(c)
    const status = vi.spyOn(installation, 'status')
    const install = vi.spyOn(installation, 'install')
    await c.playOnServer('survival'); await c.settled()
    expect(install.mock.calls.map((call) => call[0])).toEqual(['26.3'])
    expect(status.mock.calls.every((call) => call[0] === '26.3')).toBe(true)
    expect(launch.requests).toMatchObject([{ versionId: '26.3', server: { host: 'play.mc-world.example', port: 25565 } }])
    expect(diagnostics.started).toEqual(['26.3'])
    expect(c.state()).toMatchObject({ kind: 'running', serverVersion: '26.3' })
    expect(seen.filter((s) => s.kind === 'installing').every((s) => s.serverVersion === '26.3')).toBe(true)
    expect(settings.get().selectedVersion).toBe('1.21.1')

    status.mockClear()
    launch.handle.exit(0); await c.settled()
    expect(status.mock.calls.at(-1)?.[0]).toBe('1.21.1')
    expect(c.state()).toEqual({ kind: 'idle', install: 'installed' })
  })

  it("Retry after a crash on the server's version starts that version again; plain Play uses the selected one", async () => {
    const { c } = withServers(undefined, async () => true)
    await ready(c)
    await c.playOnServer('survival'); await c.settled()
    launch.handle.exit(1); await c.settled()
    expect(c.state()).toMatchObject({ kind: 'error', retry: 'play', serverVersion: '26.3' })
    await c.retry(); await c.settled()
    launch.handle.exit(1); await c.settled()
    await c.primary(); await c.settled()
    expect(launch.requests.map((r) => r.versionId)).toEqual(['26.3', '26.3', '1.21.1'])
    expect(c.state()).not.toHaveProperty('serverVersion')
  })

  it('a server version that cannot be installed falls back to the selected version', async () => {
    const { c, logger } = withServers(undefined, async () => false)
    await ready(c)
    await c.playOnServer('survival'); await c.settled()
    expect(launch.requests).toMatchObject([{ versionId: '1.21.1' }])
    expect(c.state()).not.toHaveProperty('serverVersion')
    expect(logger.entries.some((e) => e.msg === 'server version is not available; starting the selected version')).toBe(true)
  })

  it('a server on the selected version needs no lookup', async () => {
    const versionAvailable = vi.fn(async () => true)
    const { c } = withServers(undefined, versionAvailable)
    settings.update({ selectedVersion: '26.3' })
    await ready(c)
    await c.playOnServer('survival'); await c.settled()
    expect(versionAvailable).not.toHaveBeenCalled()
    expect(launch.requests).toMatchObject([{ versionId: '26.3' }])
  })

  it('while the game runs a server join is refused (ALREADY_RUNNING)', async () => {
    const { c } = withServers()
    await ready(c)
    await c.primary(); await c.settled()
    await expect(c.playOnServer('survival')).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    expect(launch.startCalls).toBe(1)
  })
})

describe('GameController: MC-World skins', () => {
  function withSkins(prepare: (id: string) => Promise<{ versionId: string }>) {
    settings = new FakeSettings(); installation = new FakeInstallation(); java = new FakeJava(); launch = new FakeLaunch()
    session = new FakeSession(); diagnostics = new FakeDiagnostics()
    installation.state = 'installed'; java.installed = true
    return new GameControllerImpl({ settings, installation, java, launch, session, diagnostics, logger: spyLogger(), clock: { now: () => 1 }, skins: { prepare } })
  }

  it('starts the version the skin setup returns (the Fabric profile) after checking the vanilla install', async () => {
    const prepare = vi.fn(async (id: string) => ({ versionId: `fabric-loader-0.20.1-${id}` }))
    const c = withSkins(prepare)
    await ready(c)
    await c.primary()
    await c.settled()
    expect(prepare).toHaveBeenCalledWith('1.21.1', undefined)
    expect(launch.requests[0]?.versionId).toBe('fabric-loader-0.20.1-1.21.1')
    expect(diagnostics.started).toEqual(['1.21.1'])
    expect(c.state().kind).toBe('running')
  })

  it('starts vanilla when the skin setup falls back', async () => {
    const c = withSkins(async (id) => ({ versionId: id }))
    await ready(c)
    await c.primary()
    await c.settled()
    expect(launch.requests[0]?.versionId).toBe('1.21.1')
  })
})

describe('GameController: the mods are updated before the start', () => {
  it('before the mods are read, with the progress in the state; not for a seed world and not after they were compared with a server', async () => {
    const order: string[] = [], base = { diagnostics: new FakeDiagnostics(), java: new FakeJava(), installation: new FakeInstallation(), settings: new FakeSettings(), session: new FakeSession(), launch: new FakeLaunch() }
    base.installation.state = 'installed'; base.java.installed = true
    const c = new GameControllerImpl({
      ...base, logger: spyLogger(), clock: { now: () => 1 }, versionAvailable: async () => true,
      updateMods: async (id, onProgress) => { order.push(`update ${id}`); onProgress(0.5); onProgress(0.501); onProgress(1) },
      skins: { prepare: async (id) => { order.push('prepare'); return { versionId: id } } },
    })
    const states: GameState[] = [], stop = async () => { await c.stop(); await vi.waitFor(() => expect(c.state().kind).toBe('idle')); base.launch.handle = new FakeHandle() }
    c.subscribe((s) => states.push(s))
    await ready(c)
    await c.primary()
    await c.settled()
    expect(order).toEqual(['update 1.21.1', 'prepare'])
    expect(states.filter(({ kind }) => kind === 'launching')).toEqual([{ kind: 'launching' }, { kind: 'launching', progress: 0.5 }, { kind: 'launching', progress: 1 }, { kind: 'launching' }])
    await stop()
    order.length = 0
    await c.playAt({ host: '127.0.0.1', port: 1 }, '1.21.1', { key: 'friend:A', mods: [], updated: true })
    await c.settled()
    await stop()
    await c.playSeedWorld({ seed: '1', version: '26.3' })
    await c.settled()
    expect(order).toEqual(['prepare'])
  })
})

describe('a mod that does not let the game start', () => {
  async function crashed(code: number, culprit: string | null, lines: string[] = ['x'], updated = false) {
    let works = 0
    const seenLogs: string[][] = [], mod = new BrokenMod({ culprit: (log) => { seenLogs.push([...log]); return log.length ? culprit : null }, turnOff: async () => undefined, updated: () => updated, works: () => void works++ })
    make()
    const c = new GameControllerImpl({ settings, installation, java, launch, session, diagnostics, logger: spyLogger(), clock: { now: () => 1 }, brokenMod: mod })
    installation.state = 'installed'; java.installed = true
    await ready(c)
    mod.gameLine('of the game before')
    await c.primary(); await c.settled()
    for (const line of lines) mod.gameLine(line)
    launch.handle.exit(code)
    return { c, seenLogs, works }
  }

  it('is named in place of the common error, and Play is still there', async () => {
    const { c, seenLogs } = await crashed(1, 'Castle Blocks')
    expect(c.state()).toMatchObject({ kind: 'error', error: { code: 'MOD_FAILED', params: { name: 'Castle Blocks' } }, retry: 'play' })
    expect(seenLogs).toEqual([['x']])
  })

  it('stays the common error when it is not certain, and after the game has started', async () => {
    expect((await crashed(1, null)).c.state()).toMatchObject({ kind: 'error', error: { code: 'GAME_CRASHED', params: { code: 1 } } })
    for (const up of ['[INFO] net.minecraft: Sound engine started', '[INFO] x: Starting integrated minecraft server version 26.4', '[INFO] x: Connecting to play.example.com, 25565']) {
      expect((await crashed(1, 'Castle Blocks', ['x', up, 'y'])).c.state()).toMatchObject({ error: { code: 'GAME_CRASHED' } })
    }
    expect((await crashed(0, 'Castle Blocks')).c.state()).toMatchObject({ kind: 'idle' })
  })

  it('after an update the way back comes first, only until the game has started once', async () => {
    const first = await crashed(1, 'Castle Blocks', ['x'], true)
    expect([first.c.state(), first.works]).toMatchObject([{ kind: 'error', error: { code: 'UPDATE_FAILED' }, retry: 'play' }, 0])
    const later = await crashed(1, null, ['x', '[INFO] net.minecraft: Sound engine started', 'y'], true)
    expect([later.c.state(), later.works]).toMatchObject([{ error: { code: 'GAME_CRASHED' } }, 1])
    expect((await crashed(0, null, ['x'], true)).c.state()).toMatchObject({ kind: 'idle' })
  })
})
