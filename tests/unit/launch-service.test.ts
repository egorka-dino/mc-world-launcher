import { describe, expect, it, vi } from 'vitest'
import { GameLogLineParser } from '../../src/adapters/xmcl/gameLog'
import { buildLaunchOptions, summarizeLaunchCommand, supportsQuickPlay } from '../../src/adapters/xmcl/launcher'
import type { GameProcessHandle, LaunchRequest } from '../../src/core/ports'
import { LaunchServiceImpl } from '../../src/core/services/LaunchService'
import type { ResolvedJava } from '../../src/shared/java'
import type { LaunchSession } from '../../src/shared/session'
import { spyLogger } from '../helpers/testDeps'

const session: LaunchSession = { name: 'Steve', uuid: '5627dd98-e6be-3c21-b8a8-e92344183641', accessToken: 'tok', userType: 'legacy' }
const java: ResolvedJava = { path: '/j/bin/java', version: '21.0.13.1', major: 21, arch: 'arm64', source: 'managed' }

class FakeHandle implements GameProcessHandle {
  pid = 7
  kills: string[] = []
  private exits: ((c: number | null, s: string | null) => void)[] = []
  onOutput = vi.fn()
  onExit(cb: (c: number | null, s: string | null) => void) { this.exits.push(cb) }
  kill(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM') { this.kills.push(signal) }
  exit(code: number | null, signal: string | null = null) { for (const cb of this.exits) cb(code, signal) }
}
function make(killTimeoutMs = 50) {
  const handle = new FakeHandle()
  const requests: LaunchRequest[] = []
  const launcher = { start: vi.fn(async (r: LaunchRequest) => { requests.push(r); return handle }) }
  const svc = new LaunchServiceImpl({ launcher, settings: { get: () => ({ gameDir: '/g', memoryMb: 3072 }) as never }, logger: spyLogger(), killTimeoutMs })
  return { svc, handle, launcher, requests }
}
const req = { versionId: '1.21.1', java, session }

describe('buildLaunchOptions', () => {
  const lr: LaunchRequest = { gameDir: '/g', versionId: '1.21.1', javaPath: '/j/bin/java', memoryMb: 3072, session }
  it('takes memory from settings, the profile and token from the session, and the launcher identity', () => {
    expect(buildLaunchOptions(lr, 'darwin')).toMatchObject({
      gamePath: '/g', resourcePath: '/g', version: '1.21.1', javaPath: '/j/bin/java',
      maxMemory: 3072, minMemory: 1024,
      gameProfile: { name: 'Steve', id: session.uuid }, accessToken: 'tok', userType: 'legacy',
      launcherName: 'mc-world-launcher', launcherBrand: 'MC World', extraExecOption: { detached: false, windowsHide: true },
    })
  })
  it('lets the Windows game process survive when the launcher exits', () => {
    expect(buildLaunchOptions(lr, 'win32').extraExecOption).toMatchObject({ detached: true, windowsHide: true })
  })
  it('never asks for more minimum memory than the maximum', () => {
    expect(buildLaunchOptions(lr)).not.toHaveProperty('extraJVMArgs')
    expect(buildLaunchOptions({ ...lr, fabricModsFile: '/m/join.txt' }).extraJVMArgs).toEqual(['-Dfabric.addMods=@/m/join.txt'])
    expect(buildLaunchOptions({ ...lr, fabricModsFile: '/m/join.txt', fabricModsFolder: '/m/none' }).extraJVMArgs).toEqual(['-Dfabric.addMods=@/m/join.txt', '-Dfabric.modsFolder=/m/none'])
    expect(buildLaunchOptions({ ...lr, memoryMb: 512 })).toMatchObject({ minMemory: 512, maxMemory: 512 })
  })
  it('joins a server with --quickPlayMultiplayer when the version supports it, --server/--port otherwise', () => {
    const server = { host: 'play.mc-world.example', port: 25570 }
    const modern = { arguments: { game: ['--demo', { rules: [{ action: 'allow', features: { is_quick_play_multiplayer: true } }], value: ['--quickPlayMultiplayer', '${quick_play_multiplayer}'] }], jvm: [] } }
    const old = { arguments: { game: ['--username', '${auth_player_name}'], jvm: [] } }
    expect(supportsQuickPlay(modern as never)).toBe(true)
    expect(supportsQuickPlay(old as never)).toBe(false)
    const quick = buildLaunchOptions({ ...lr, server }, 'darwin', modern as never)
    expect(quick).toMatchObject({ quickPlayMultiplayer: 'play.mc-world.example:25570' })
    expect(quick.server).toBeUndefined()
    const legacy = buildLaunchOptions({ ...lr, server }, 'darwin', old as never)
    expect(legacy).toMatchObject({ server: { ip: 'play.mc-world.example', port: 25570 } })
    expect(legacy.quickPlayMultiplayer).toBeUndefined()
    const plain = buildLaunchOptions(lr, 'darwin')
    expect(plain.server).toBeUndefined()
    expect(plain.quickPlayMultiplayer).toBeUndefined()
  })
  it('logs the server a game joins (the address is not a secret)', () => {
    expect(summarizeLaunchCommand(['java', '-Xmx2G', 'net.minecraft.client.main.Main', '--accessToken', 'secret', '--quickPlayMultiplayer', 'a.example:25570'])).toBe(
      'java -Xmx2G net.minecraft.client.main.Main --accessToken <omitted> --quickPlayMultiplayer a.example:25570',
    )
  })
})

describe('LaunchService', () => {
  it('starts with game dir and memory from settings', async () => {
    const { svc, requests, handle } = make()
    expect(await svc.start(req)).toBe(handle)
    expect(requests[0]).toEqual({ gameDir: '/g', versionId: '1.21.1', javaPath: '/j/bin/java', memoryMb: 3072, session })
    expect(svc.isRunning()).toBe(true)
  })

  it('rejects a second start while running and while starting', async () => {
    const { svc, launcher } = make()
    const first = svc.start(req)
    await expect(svc.start(req)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' }) // still starting
    await first
    await expect(svc.start(req)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    expect(launcher.start).toHaveBeenCalledTimes(1)
  })

  it('allows a new start after exit and after a failed start', async () => {
    const { svc, handle, launcher } = make()
    launcher.start.mockRejectedValueOnce(new Error('spawn failed'))
    await expect(svc.start(req)).rejects.toThrow('spawn failed')
    expect(svc.isRunning()).toBe(false)
    await svc.start(req)
    handle.exit(0)
    expect(svc.isRunning()).toBe(false)
    await expect(svc.start(req)).resolves.toBe(handle)
  })

  it('stop sends SIGTERM and resolves when the process exits, without SIGKILL', async () => {
    const { svc, handle } = make()
    await svc.start(req)
    const stopped = svc.stop()
    expect(handle.kills).toEqual(['SIGTERM'])
    handle.exit(143)
    await stopped
    expect(handle.kills).toEqual(['SIGTERM'])
    expect(svc.isRunning()).toBe(false)
  })

  it('stop escalates to SIGKILL after the grace period', async () => {
    const { svc, handle } = make(20)
    await svc.start(req)
    const stopped = svc.stop()
    await new Promise((r) => setTimeout(r, 60))
    expect(handle.kills).toEqual(['SIGTERM', 'SIGKILL'])
    handle.exit(null, 'SIGKILL')
    await stopped
  })

  it('stop with nothing running resolves immediately', async () => {
    await expect(make().svc.stop()).resolves.toBeUndefined()
  })
})

describe('GameLogLineParser', () => {
  const run = (...chunks: string[]): string[] => {
    const out: string[] = []
    const p = new GameLogLineParser((l) => out.push(l))
    chunks.forEach((c) => p.push(c))
    p.end()
    return out
  }
  const event = (level: string, logger: string, msg: string, throwable?: string): string =>
    `<log4j:Event logger="${logger}" timestamp="1" level="${level}" thread="Render thread">\n  <log4j:Message><![CDATA[${msg}]]></log4j:Message>\n${throwable ? `  <log4j:Throwable><![CDATA[${throwable}]]></log4j:Throwable>\n` : ''}</log4j:Event>\n`

  it('passes plain lines through, handling \\r\\n and partial chunks', () => {
    expect(run('a\r\nb', 'c\nd')).toEqual(['a', 'bc', 'd'])
  })
  it('turns a log4j event into [LEVEL] logger: message', () => {
    expect(run(event('INFO', 'net.minecraft.client.Minecraft', 'Sound engine started'))).toEqual(['[INFO] net.minecraft.client.Minecraft: Sound engine started'])
  })
  it('assembles events split across arbitrary chunk boundaries', () => {
    const text = event('WARN', 'x.Y', 'one') + event('ERROR', 'x.Z', 'two')
    for (const size of [1, 3, 7, 50]) {
      const chunks = text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? []
      expect(run(...chunks)).toEqual(['[WARN] x.Y: one', '[ERROR] x.Z: two'])
    }
  })
  it('keeps multi-line messages and throwables as separate lines', () => {
    expect(run(event('ERROR', 'a.B', 'failed\nsecond line', 'java.lang.Boom\n\tat x.y(Z.java:1)'))).toEqual([
      '[ERROR] a.B: failed', 'second line', 'java.lang.Boom', '\tat x.y(Z.java:1)',
    ])
  })
  it('joins split CDATA sections and mixes events with plain lines in order', () => {
    expect(run('before\n', event('INFO', 'a.B', 'x]]]]><![CDATA[>y'), 'after\n')).toEqual(['before', '[INFO] a.B: x]]>y', 'after'])
  })
  it('flushes an unfinished event and a final line without newline at the end', () => {
    expect(run('<log4j:Event logger="a" level="INFO">\n<log4j:Message><![CDATA[cut')).toEqual(['<log4j:Event logger="a" level="INFO">', '<log4j:Message><![CDATA[cut'])
    expect(run('tail')).toEqual(['tail'])
  })
})
