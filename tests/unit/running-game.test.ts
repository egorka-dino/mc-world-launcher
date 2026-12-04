import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { GameControllerImpl } from '../../src/core/GameController'
import { LaunchServiceImpl } from '../../src/core/services/LaunchService'
import type { ProcessInspector, RunningGameRecord, RunningGameRegistry } from '../../src/core/services/LaunchService'
import { FileRunningGameRegistry, adoptGameProcess, inspectProcess, retryingInspector } from '../../src/adapters/xmcl/runningGame'
import { spawnGameProcess } from '../../src/adapters/xmcl/launcher'
import type { ResolvedJava } from '../../src/shared/java'
import type { LaunchSession } from '../../src/shared/session'
import { FakeDiagnostics, FakeHandle, FakeInstallation, FakeJava, FakeLaunch, FakeSession, FakeSettings } from '../helpers/fakeServices'
import { spyLogger } from '../helpers/testDeps'

class MemRegistry implements RunningGameRegistry {
  rec: RunningGameRecord | null = null
  save(r: RunningGameRecord) { this.rec = r }
  load() { return this.rec }
  clear() { this.rec = null }
}
const session: LaunchSession = { name: 'Steve', uuid: 'u', accessToken: 't', userType: 'legacy' }
const java: ResolvedJava = { path: '/j/bin/java', version: '21', major: 21, arch: 'arm64', source: 'managed' }
const record: RunningGameRecord = { pid: 4242, startedAt: 7, versionId: '1.21.1', javaPath: '/j/bin/java', gameDir: '/g', processStart: 'Thu Dec  4 10:00:00 2026' }
const goodInfo = { started: record.processStart, command: '/j/bin/java -Xmx2G net.minecraft.client.main.Main --username Steve --gameDir /g --version 1.21.1' }

function service(opts: { registry?: MemRegistry; inspect?: ProcessInspector; adoptHandle?: FakeHandle } = {}) {
  const registry = opts.registry ?? new MemRegistry()
  const handle = opts.adoptHandle ?? new FakeHandle()
  const inspect = opts.inspect ?? (async () => goodInfo)
  const svc = new LaunchServiceImpl({
    launcher: { start: async () => new FakeHandle() }, settings: { get: () => ({ gameDir: '/g', memoryMb: 1024 }) as never },
    logger: spyLogger(), registry, inspect, adopt: () => handle, killTimeoutMs: 30,
  })
  return { svc, registry, handle }
}

describe('a game that outlives the launcher (review finding 3)', () => {
  it('start() records the running game and its exit clears the record', async () => {
    const { svc, registry } = service()
    const h = await svc.start({ versionId: '1.21.1', java, session })
    await new Promise((r) => setTimeout(r, 5))
    expect(registry.rec).toMatchObject({ pid: 4242, versionId: '1.21.1', javaPath: '/j/bin/java', gameDir: '/g', processStart: goodInfo.started })
    ;(h as FakeHandle).exit(0)
    expect(registry.rec).toBeNull()
  })

  it('a restarted launcher takes over the live game: isRunning, no second start, and Stop reaches it', async () => {
    const registry = new MemRegistry()
    registry.rec = record
    const { svc, handle } = service({ registry })
    const found = await svc.recover()
    expect(found?.record.pid).toBe(4242)
    expect(svc.isRunning()).toBe(true)
    await expect(svc.start({ versionId: '1.21.1', java, session })).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    const stopped = svc.stop()
    expect(handle.kills).toEqual(['SIGTERM'])
    handle.exit(0)
    await stopped
    expect(svc.isRunning()).toBe(false)
    expect(registry.rec).toBeNull()
  })

  it('a dead process or an unrelated process with a reused pid is not taken over, and the record is forgotten', async () => {
    for (const inspect of [async () => null, async () => ({ ...goodInfo, command: '/usr/bin/vim notes.txt' }), async () => ({ ...goodInfo, started: 'Fri Jan  1 00:00:00 2027' }), async () => ({ ...goodInfo, command: '/j/bin/java -jar other.jar --gameDir /somewhere-else' })] as ProcessInspector[]) {
      const registry = new MemRegistry()
      registry.rec = record
      const { svc } = service({ registry, inspect })
      expect(await svc.recover()).toBeNull()
      expect(svc.isRunning()).toBe(false)
      expect(registry.rec).toBeNull()
    }
  })

  it('a lookup that fails (e.g. a cold Windows CIM query timing out) is not "not running": the record is kept for the next try', async () => {
    const registry = new MemRegistry()
    registry.rec = record
    const { svc } = service({ registry, inspect: async () => { throw new Error('process lookup failed after 20000 ms: timed out') } })
    expect(await svc.recover()).toBeNull()
    expect(svc.isRunning()).toBe(false)
    expect(registry.rec).toEqual(record)
  })

  it('start() still records the game when its start time cannot be read, and says so in the log', async () => {
    const registry = new MemRegistry()
    const logger = spyLogger()
    const svc = new LaunchServiceImpl({
      launcher: { start: async () => new FakeHandle() }, settings: { get: () => ({ gameDir: '/g', memoryMb: 1024 }) as never },
      logger, registry, inspect: async () => { throw new Error('timed out') }, adopt: () => new FakeHandle(), killTimeoutMs: 30,
    })
    await svc.start({ versionId: '1.21.1', java, session })
    await vi.waitFor(() => expect(registry.rec).toMatchObject({ pid: 4242, processStart: '' }))
    expect(logger.entries.some((e) => e.level === 'warn' && e.msg.includes('start time'))).toBe(true)
  })

  it('retryingInspector retries failed lookups with backoff, but returns a definite answer (even null) at once', async () => {
    const sleeps: number[] = []
    const sleep = async (ms: number) => void sleeps.push(ms)
    let calls = 0
    const flaky = retryingInspector(async () => (++calls < 3 ? Promise.reject(new Error('timed out')) : goodInfo), [1000, 3000], sleep)
    expect(await flaky(1)).toEqual(goodInfo)
    expect(sleeps).toEqual([1000, 3000])

    sleeps.length = 0
    const gone = vi.fn(async () => null)
    expect(await retryingInspector(gone, [1000], sleep)(1)).toBeNull()
    expect(gone).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([])

    await expect(retryingInspector(async () => { throw new Error('still down') }, [5, 5], sleep)(1)).rejects.toThrow('still down')
    expect(sleeps).toEqual([5, 5])
  })

  it('without a record there is nothing to take over', async () => {
    expect(await service().svc.recover()).toBeNull()
  })

  it('the controller shows the taken-over game as running: Play refused, Stop works, exit returns to idle', async () => {
    const settings = new FakeSettings(); const launch = new FakeLaunch(); const handle = new FakeHandle()
    const c = new GameControllerImpl({
      settings, installation: new FakeInstallation(), java: new FakeJava(), launch, session: new FakeSession(), diagnostics: new FakeDiagnostics(),
      logger: spyLogger(), clock: { now: () => 1 },
      recover: async () => ({ handle, record: { pid: 4242, startedAt: 7 } }),
    })
    expect(await c.adoptRunning()).toBe(true)
    expect(c.state()).toEqual({ kind: 'running', pid: 4242, startedAt: 7 })
    await expect(c.primary()).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    expect(launch.startCalls).toBe(0)
    handle.exit(0)
    expect(c.state()).toEqual({ kind: 'idle', install: 'installed' })
  })

  it('adoptRunning does nothing when nothing is left over or the controller is busy', async () => {
    const c = new GameControllerImpl({
      settings: new FakeSettings(), installation: new FakeInstallation(), java: new FakeJava(), launch: new FakeLaunch(), session: new FakeSession(),
      diagnostics: new FakeDiagnostics(), logger: spyLogger(), clock: { now: () => 1 }, recover: vi.fn(async () => null),
    })
    expect(await c.adoptRunning()).toBe(false)
    expect(c.state()).toEqual({ kind: 'idle', install: 'unknown' })
  })
})

describe('real process: the game survives a launcher restart (integration)', () => {
  const fakeGame = join(__dirname, '../fixtures/fake-game.mjs')

  it('a second LaunchService over the same registry finds the live process by pid, start time and command, and stops it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcwl-run-'))
    const gameDir = join(dir, 'Папка игры')
    const gameDirArg = process.platform === 'win32' ? gameDir.replaceAll('\\', '/') : gameDir
    const file = join(dir, 'running-game.json')
    const mk = () => new LaunchServiceImpl({
      launcher: { start: () => spawnGameProcess(process.execPath, [fakeGame, '--gameDir', gameDirArg]) },
      settings: { get: () => ({ gameDir, memoryMb: 1024 }) as never }, logger: spyLogger(), killTimeoutMs: 1000,
      registry: new FileRunningGameRegistry(file), inspect: inspectProcess, adopt: (pid) => adoptGameProcess(pid, 50),
    })
    const first = mk()
    const handle = await first.start({ versionId: 'v', java: { ...java, path: process.execPath }, session })
    try {
      await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 75_000, interval: 50 })
      expect(new FileRunningGameRegistry(file).load()?.processStart).toBeTruthy()

      const restarted = mk()
      const found = await restarted.recover()
      expect(found?.record.pid).toBe(handle.pid)
      expect(restarted.isRunning()).toBe(true)
      await expect(restarted.start({ versionId: 'v', java: { ...java, path: process.execPath }, session })).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })

      await restarted.stop()
      expect(restarted.isRunning()).toBe(false)
      expect(await inspectProcess(handle.pid)).toBeNull()
      expect(new FileRunningGameRegistry(file).load()).toBeNull()
    } finally {
      await first.stop()
    }
  }, 150_000)
})
