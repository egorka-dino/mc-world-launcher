import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Runs the real swap script on macOS with two fake .app folders and a dummy pid.
const script = resolve('build/mac-apply-update.sh')
const mac = process.platform === 'darwin'

function fakeApp(dir: string, name: string, version: string) {
  const app = join(dir, name)
  mkdirSync(join(app, 'Contents'), { recursive: true })
  writeFileSync(join(app, 'Contents', 'version'), version)
  return app
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'mcwl-apply-'))
  const apps = join(root, 'Applications')
  mkdirSync(apps)
  const cur = fakeApp(apps, 'MC World Launcher.app', 'old')
  const staged = join(root, 'staged')
  mkdirSync(staged)
  const next = fakeApp(staged, 'MC World Launcher.app', 'new')
  return { root, cur, next, backup: join(root, 'previous'), log: join(root, 'logs', 'update.log') }
}

const run = (args: string[]) => {
  try {
    execFileSync('/bin/sh', [script, ...args], { stdio: 'pipe' })
    return 0
  } catch (e) {
    return (e as { status: number }).status
  }
}
const version = (app: string) => readFileSync(join(app, 'Contents', 'version'), 'utf8')

describe.skipIf(!mac)('mac-apply-update.sh', () => {
  it('waits for the pid, swaps the bundles and keeps the old one in the backup folder', async () => {
    const t = setup()
    const sleeper = spawn('/bin/sleep', ['1'], { stdio: 'ignore' })
    const started = Date.now()
    const code = await new Promise<number>((done) => {
      const p = spawn('/bin/sh', [script, String(sleeper.pid), t.cur, t.next, t.backup, t.log, '0', '0'], { stdio: 'ignore' })
      p.on('exit', (c) => done(c ?? -1))
    })
    expect(code).toBe(0)
    expect(Date.now() - started).toBeGreaterThanOrEqual(800) // it did wait for the pid
    expect(version(t.cur)).toBe('new')
    expect(version(join(t.backup, 'MC World Launcher.app'))).toBe('old')
    expect(existsSync(t.next)).toBe(false)
    const log = readFileSync(t.log, 'utf8')
    expect(log).toContain('update started')
    expect(log).toContain('update installed')
  })

  it('rolls back when the new bundle cannot be moved into place', () => {
    const t = setup()
    execFileSync('/usr/bin/chflags', ['uchg', t.next]) // immutable: rename fails, like a broken disk or permission
    try {
      expect(run(['999999', t.cur, t.next, t.backup, t.log, '0', '0'])).toBe(1)
    } finally {
      execFileSync('/usr/bin/chflags', ['nouchg', t.next])
    }
    expect(version(t.cur)).toBe('old')
    const log = readFileSync(t.log, 'utf8')
    expect(log).toContain('ROLLBACK: could not move the new bundle into place')
    expect(log).toContain('rollback done: previous version restored')
  })

  it('rolls back when the new bundle fails verification (fake bundles are not signed)', () => {
    const t = setup()
    expect(run(['999999', t.cur, t.next, t.backup, t.log, '0', '1'])).toBe(1)
    expect(version(t.cur)).toBe('old')
    expect(readFileSync(t.log, 'utf8')).toContain('does not pass codesign verification')
  })

  it('refuses bad arguments without touching anything', () => {
    const t = setup()
    expect(run(['not-a-pid', t.cur, t.next, t.backup, t.log, '0'])).toBe(2)
    expect(run(['1', t.cur, join(t.root, 'missing.app'), t.backup, t.log, '0'])).toBe(2)
    expect(version(t.cur)).toBe('old')
  })
})
