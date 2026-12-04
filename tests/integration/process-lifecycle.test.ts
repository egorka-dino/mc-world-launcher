import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { spawnGameProcess } from '../../src/adapters/xmcl/launcher'
import type { GameProcessHandle, GameProcessLauncher } from '../../src/core/ports'
import { LaunchServiceImpl } from '../../src/core/services/LaunchService'
import type { LaunchSession } from '../../src/shared/session'
import { spyLogger } from '../helpers/testDeps'

const fakeGame = join(__dirname, '../fixtures/fake-game.mjs')
const session: LaunchSession = { name: 'Steve', uuid: 'u', accessToken: 't', userType: 'legacy' }
const java = { path: process.execPath, version: '21', major: 21, arch: 'arm64' as const, source: 'managed' as const }
const req = { versionId: 'v', java, session }

/** A GameProcessLauncher whose "game" is a Node script. */
function launcherFor(...args: string[]): GameProcessLauncher {
  return { start: () => spawnGameProcess(process.execPath, [fakeGame, ...args]) }
}
const service = (launcher: GameProcessLauncher, killTimeoutMs = 300) =>
  new LaunchServiceImpl({ launcher, settings: { get: () => ({ gameDir: '/tmp', memoryMb: 1024 }) as never }, logger: spyLogger(), killTimeoutMs })

function collect(h: GameProcessHandle) {
  const lines: [string, string][] = []
  h.onOutput((s, l) => lines.push([s, l]))
  const exit = new Promise<[number | null, string | null]>((r) => h.onExit((c, s) => r([c, s])))
  return { lines, exit }
}

describe('process lifecycle with a fake game', () => {
  it('delivers lines in order on the right stream, with partial chunks and CRLF handled', async () => {
    const h = await service(launcherFor('--exit=0')).start(req)
    const { lines, exit } = collect(h)
    expect(await exit).toEqual([0, null])
    expect(lines.filter(([s]) => s === 'stdout').map(([, l]) => l)).toEqual(['out-1', 'partial', 'out-3'])
    expect(lines.filter(([s]) => s === 'stderr').map(([, l]) => l)).toEqual(['err-1'])
  })

  it('assembles the real game log format (log4j XML) into readable lines', async () => {
    const h = await service(launcherFor('--xml', '--exit=0')).start(req)
    const { lines, exit } = collect(h)
    await exit
    expect(lines.map(([, l]) => l)).toContain('[INFO] net.minecraft.client.Minecraft: Sound engine started')
  })

  it.each([0, 3])('reports exit code %i', async (code) => {
    const h = await service(launcherFor(`--exit=${code}`)).start(req)
    expect((await collect(h).exit)[0]).toBe(code)
  })

  it('a late onExit listener still hears about an exit that already happened', async () => {
    const h = await spawnGameProcess(process.execPath, [fakeGame, '--exit=5'])
    await new Promise((r) => setTimeout(r, 400))
    const code = await new Promise<number | null>((r) => h.onExit((c) => r(c)))
    expect(code).toBe(5)
  })

  it('stop() terminates the child and clears isRunning', async () => {
    const svc = service(launcherFor())
    const h = await svc.start(req)
    const { lines, exit } = collect(h)
    await vi.waitFor(() => expect(lines).toContainEqual(['stdout', 'ready']), { timeout: 10_000, interval: 20 })
    expect(svc.isRunning()).toBe(true)
    await svc.stop()
    expect(await exit).toEqual(process.platform === 'win32' ? [null, 'SIGTERM'] : [143, null])
    expect(svc.isRunning()).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('stop() kills a process that ignores SIGTERM within the (shortened) kill timeout', async () => {
    const svc = service(launcherFor('--ignore-term'), 300)
    const h = await svc.start(req)
    const { lines, exit } = collect(h)
    // SIGTERM before the fixture has installed its handler would simply end it (a cold Node start can take longer than any fixed delay).
    await vi.waitFor(() => expect(lines).toContainEqual(['stdout', 'ready']), { timeout: 10_000, interval: 20 })
    const t = Date.now()
    await svc.stop()
    const [code, signal] = await exit
    expect(signal).toBe('SIGKILL')
    expect(code).toBeNull()
    expect(Date.now() - t).toBeLessThan(3000)
  })

  it('a second start while running is rejected with ALREADY_RUNNING', async () => {
    const svc = service(launcherFor())
    await svc.start(req)
    await expect(svc.start(req)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await svc.stop()
  })

  it('spawning a binary that does not exist → LAUNCH_FAILED', async () => {
    await expect(spawnGameProcess('/definitely/not/a/binary', [])).rejects.toMatchObject({ code: 'LAUNCH_FAILED' })
    const svc = service({ start: () => spawnGameProcess('/definitely/not/a/binary', []) })
    await expect(svc.start(req)).rejects.toMatchObject({ code: 'LAUNCH_FAILED' })
    expect(svc.isRunning()).toBe(false)
  })
})
