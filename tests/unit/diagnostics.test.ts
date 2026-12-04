import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FileLogger } from '../../src/adapters/log/fileLogger'
import { DiagnosticsServiceImpl, GAME_LOG_RING, STDERR_PREFIX } from '../../src/core/services/DiagnosticsService'
import { publicError } from '../../src/shared/errors'
import { createRedactor } from '../../src/shared/redact'
import { defaultSettings } from '../../src/shared/settings'
import { spyLogger } from '../helpers/testDeps'

const HOME = '/Users/kid'
const redact = createRedactor({ home: HOME })

function make() {
  const logsDir = mkdtempSync(join(tmpdir(), 'mcwl-logs-'))
  const launcherLog = join(logsDir, 'launcher.log')
  const logger = new FileLogger({ file: launcherLog, redact })
  let now = 1_700_000_000_000
  const settings = defaultSettings({ totalMemoryMb: 16384, gameDir: `${HOME}/Library/Application Support/MC World Launcher/game` })
  const svc = new DiagnosticsServiceImpl({
    paths: { logsDir, launcherLog },
    redact,
    clock: { now: () => (now += 1000) },
    logger: spyLogger(),
    launcherTail: (n) => logger.tail(n),
    appVersion: '0.1.0',
    system: { platform: 'darwin', arch: 'arm64', totalMemoryMb: 16384 },
    settings: { get: () => settings },
    snapshot: async () => ({ installStatus: 'installed', java: `${HOME}/Library/Application Support/MC World Launcher/runtimes/java-runtime-delta/jre.bundle/Contents/Home/bin/java 21.0.13.1 arm64` }),
  })
  return { svc, logger, logsDir, launcherLog }
}

describe('FileLogger', () => {
  it('writes redacted JSON lines', () => {
    const { logger, launcherLog } = make()
    logger.info('launching', { command: 'java --accessToken eyJabc.def.ghi --x', dir: `${HOME}/g` })
    const line = readFileSync(launcherLog, 'utf8').trim()
    const parsed = JSON.parse(line) as { level: string; msg: string; data: { command: string; dir: string } }
    expect(parsed).toMatchObject({ level: 'info', msg: 'launching' })
    expect(parsed.data.command).toContain('--accessToken <redacted>')
    expect(parsed.data.dir).toBe('~/g')
    expect(line).not.toContain('eyJ')
  })

  it('rotates at 5 MB and keeps at most 3 files', () => {
    const { logger, logsDir } = make()
    const chunk = 'x'.repeat(1000)
    for (let i = 0; i < 16_000; i++) logger.info(chunk) // ≈ 16 MB
    const files = readdirSync(logsDir).filter((f) => f.startsWith('launcher'))
    expect(files.sort()).toEqual(['launcher.1.log', 'launcher.2.log', 'launcher.log'])
    for (const f of files) expect(statSync(join(logsDir, f)).size).toBeLessThanOrEqual(5 * 1024 * 1024)
    expect(existsSync(join(logsDir, 'launcher.3.log'))).toBe(false)
  })

  it('tail returns the last lines in order and survives a missing file', () => {
    const { logger } = make()
    for (let i = 0; i < 10; i++) logger.info(`m${i}`)
    expect(logger.tail(3).map((l) => (JSON.parse(l) as { msg: string }).msg)).toEqual(['m7', 'm8', 'm9'])
    const empty = new FileLogger({ file: join(mkdtempSync(join(tmpdir(), 'mcwl-x-')), 'sub', 'launcher.log'), redact })
    expect(empty.tail(5)).toEqual([])
  })
})

describe('DiagnosticsService', () => {
  it('keeps a 2000-line ring buffer, redacts lines and marks stderr', () => {
    const { svc } = make()
    svc.startGameLog('1.21.1')
    for (let i = 0; i < GAME_LOG_RING + 50; i++) svc.appendGameLine('stdout', `line ${i}`)
    svc.appendGameLine('stderr', `boom ${HOME}/x --accessToken abc123`)
    const tail = svc.recentLog('game', 5)
    expect(tail.at(-1)).toBe(`${STDERR_PREFIX}boom ~/x --accessToken <redacted>`)
    expect(svc.recentLog('game', 5000)).toHaveLength(GAME_LOG_RING)
    expect(svc.recentLog('game', 2000)[0]).toBe('line 51')
  })

  it('writes game-<timestamp>.log files and keeps the newest 5', () => {
    const { svc, logsDir } = make()
    for (let i = 0; i < 8; i++) {
      svc.startGameLog('1.21.1')
      svc.appendGameLine('stdout', `run ${i}`)
    }
    const files = readdirSync(logsDir).filter((f) => /^game-.*\.log$/.test(f)).sort()
    expect(files).toHaveLength(5)
    expect(readFileSync(join(logsDir, files.at(-1)!), 'utf8')).toContain('run 7')
  })

  it('notifies game line subscribers with the redacted text until they unsubscribe', () => {
    const { svc } = make()
    svc.startGameLog('v')
    const seen: string[] = []
    const off = svc.onGameLine((_s, l) => seen.push(l))
    svc.appendGameLine('stdout', `a ${HOME}`)
    off()
    svc.appendGameLine('stdout', 'b')
    expect(seen).toEqual(['a ~'])
  })

  it('startGameLog clears the buffer of the previous run', () => {
    const { svc } = make()
    svc.startGameLog('v')
    svc.appendGameLine('stdout', 'old')
    svc.startGameLog('v')
    expect(svc.recentLog('game', 10)).toEqual([])
  })

  it('collect() contains every field of A§8, tails both logs, and is redacted', async () => {
    const { svc, logger } = make()
    for (let i = 0; i < 60; i++) logger.info(`launcher line ${i}`, { at: `${HOME}/x` })
    svc.startGameLog('1.21.1')
    for (let i = 0; i < 120; i++) svc.appendGameLine('stdout', `game line ${i} --accessToken eyJhbGciOi.payload.sig`)
    const report = await svc.collect({ kind: 'error', error: { ...publicError('GAME_CRASHED', { code: 1 }), details: `exit in ${HOME}/game` }, retry: 'play' })

    for (const needle of ['MC World Launcher 0.1.0', 'darwin arm64', '16384 MB', '1.21.1', 'install status: installed', 'java-runtime-delta', '21.0.13.1 arm64',
      'Memory setting: 4096 MB', 'Game dir: ~/Library/Application Support/MC World Launcher/game', 'Last state: error GAME_CRASHED']) {
      expect(report).toContain(needle)
    }
    expect(report).toContain('launcher line 59')
    expect(report).not.toContain('launcher line 9"') // only the last 50 are included
    expect(report).toContain('game line 119')
    expect(report).not.toContain('game line 19 ')
    expect(report).not.toContain(HOME)
    expect(report).not.toMatch(/eyJ|accessToken [^<]/)
  })

  it('collect() still works when the snapshot fails or the state is unknown', async () => {
    const { svc } = make()
    const bad = new DiagnosticsServiceImpl({ ...(svc as unknown as { d: ConstructorParameters<typeof DiagnosticsServiceImpl>[0] }).d, snapshot: async () => { throw new Error('probe failed') } })
    const out = await bad.collect(null)
    expect(out).toContain('Last state: unknown')
    expect(out).toContain('probe failed')
  })
})
