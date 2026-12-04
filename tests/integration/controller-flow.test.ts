import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import { XmclInstaller } from '../../src/adapters/xmcl/installer'
import { spawnGameProcess } from '../../src/adapters/xmcl/launcher'
import { GameControllerImpl } from '../../src/core/GameController'
import { DiagnosticsServiceImpl } from '../../src/core/services/DiagnosticsService'
import { InstallationServiceImpl } from '../../src/core/services/InstallationService'
import { LaunchServiceImpl } from '../../src/core/services/LaunchService'
import { ProfileServiceImpl } from '../../src/core/services/ProfileService'
import { SessionServiceImpl } from '../../src/core/services/SessionService'
import { SettingsServiceImpl } from '../../src/core/services/SettingsService'
import type { JavaResolution, JavaService } from '../../src/core/services/types'
import type { ResolvedJava } from '../../src/shared/java'
import type { GameState } from '../../src/shared/lifecycle'
import { createRedactor } from '../../src/shared/redact'
import { startFixtureServer } from '../helpers/fixtureServer'
import type { FixtureServer } from '../helpers/fixtureServer'
import { spyLogger, system } from '../helpers/testDeps'

let server: FixtureServer
beforeAll(async () => { server = await startFixtureServer() })
afterAll(async () => { await server.close() })

const fakeGame = join(__dirname, '../fixtures/fake-game.mjs')
const javaOk: ResolvedJava = { path: process.execPath, version: '21.0.0', major: 21, arch: 'arm64', source: 'managed' }
const fakeJava: JavaService = {
  requirement: async () => ({ component: 'java-runtime-delta', major: 21 }),
  resolve: async (): Promise<JavaResolution> => ({ found: javaOk }),
  ensure: async () => javaOk,
  validateCustom: async () => javaOk,
  detect: async () => [],
}

function build(gameArgs: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'mcwl-flow-'))
  const logger = spyLogger()
  const settings = new SettingsServiceImpl({ store: new MemoryStore(), system: system(16), defaultGameDir: join(root, 'game'), logger })
  settings.update({ selectedVersion: server.version.id })
  const session = new SessionServiceImpl(new ProfileServiceImpl(settings))
  const meta = { id: server.version.id, url: `${server.baseUrl}/${server.version.id}.json`, sha1: server.version.jsonSha1, releaseTime: '2026-01-01T00:00:00Z' }
  const installer = new XmclInstaller({ hosts: { assetsHost: `${server.baseUrl}/assets` }, retryBaseDelay: 5, progressIntervalMs: 10 })
  const installation = new InstallationServiceImpl({ installer, versions: { getMeta: async () => meta }, settings, logger })
  const launch = new LaunchServiceImpl({ launcher: { start: () => spawnGameProcess(process.execPath, [fakeGame, ...gameArgs]) }, settings, logger, killTimeoutMs: 500 })
  const diagnostics = new DiagnosticsServiceImpl({
    paths: { logsDir: join(root, 'logs'), launcherLog: join(root, 'logs', 'launcher.log') },
    redact: createRedactor(), clock: { now: Date.now }, logger, launcherTail: () => [], appVersion: 'test',
    system: system(16), settings, snapshot: async () => ({ installStatus: 'x', java: 'y' }),
  })
  const controller = new GameControllerImpl({ settings, installation, java: fakeJava, launch, session, diagnostics, logger, clock: { now: Date.now } })
  const states: GameState[] = []
  controller.subscribe((s) => states.push(s))
  return { controller, session, diagnostics, states, settings }
}
const until = async (fn: () => boolean, ms = 5000): Promise<void> => {
  const t = Date.now()
  while (!fn() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 10))
  if (!fn()) throw new Error('timed out')
}

describe('controller end to end without Electron (real installer on the fixture server + fake game)', () => {
  it('install and play → running; game output reaches diagnostics; stop → idle; second play downloads nothing', async () => {
    server.reset()
    const { controller, session, diagnostics, states } = build([])
    session.setNickname('Steve')
    await controller.refresh(); await controller.settled()
    expect(controller.state()).toEqual({ kind: 'idle', install: 'missing' })

    await controller.primary()
    await until(() => controller.state().kind === 'running')
    expect(states.some((s) => s.kind === 'installing')).toBe(true)
    await until(() => diagnostics.recentLog('game', 10).some((l) => l.includes('out-3')))
    expect(diagnostics.recentLog('game', 10)).toEqual(expect.arrayContaining(['out-1', '[stderr] err-1', 'partial', 'out-3']))

    await controller.stop()
    await until(() => controller.state().kind === 'idle')
    expect(controller.state()).toEqual({ kind: 'idle', install: 'installed' })

    server.reset()
    await controller.primary()
    await until(() => controller.state().kind === 'running')
    expect(server.requests).toEqual([]) // nothing downloaded again
    await controller.stop()
    await until(() => controller.state().kind === 'idle')
  })

  it('a game that exits with code 3 becomes error{GAME_CRASHED} and can be retried', async () => {
    const { controller, session } = build(['--exit=3'])
    session.setNickname('Steve')
    await controller.refresh(); await controller.settled()
    await controller.primary()
    await until(() => controller.state().kind === 'error')
    expect(controller.state()).toMatchObject({ kind: 'error', retry: 'play', error: { code: 'GAME_CRASHED', params: { code: 3 } } })
  })

  it('without a nickname nothing is downloaded and the error asks for one', async () => {
    server.reset()
    const { controller } = build([])
    await controller.refresh(); await controller.settled()
    await controller.primary()
    expect(controller.state()).toMatchObject({ kind: 'error', error: { code: 'NICKNAME_REQUIRED' } })
    expect(server.requests).toEqual([])
  })
})
