import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Runs the real helper (build/mac-apply-update.sh) on macOS with small fake .app folders and a dummy pid.
const script = resolve('build/mac-apply-update.sh')
const mac = process.platform === 'darwin'
const BID = 'fun.egorka.mcworld.launcher'

/** A minimal app: Info.plist, an executable and a marker file with its "content". `signed` adds an ad-hoc signature. */
function fakeApp(dir: string, name: string, version: string, opts: { signed?: boolean; id?: string } = {}): string {
  const app = join(dir, name)
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
  mkdirSync(join(app, 'Contents', 'Resources'), { recursive: true })
  writeFileSync(join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${opts.id ?? BID}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleExecutable</key><string>launcher</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>
`)
  writeFileSync(join(app, 'Contents', 'MacOS', 'launcher'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(app, 'Contents', 'MacOS', 'launcher'), 0o755)
  writeFileSync(join(app, 'Contents/Resources/version'), version)
  if (opts.signed) execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'pipe' })
  return app
}

function setup(opts: { signed?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mcwl-apply-')))
  const apps = join(root, 'Applications')
  const data = join(root, 'data')
  const updates = join(data, 'updates')
  mkdirSync(apps)
  mkdirSync(join(updates, '0.2.1', 'extracted'), { recursive: true })
  const cur = fakeApp(apps, 'MC World Launcher.app', '0.2.0', opts)
  const next = fakeApp(join(updates, '0.2.1', 'extracted'), 'MC World Launcher.app', '0.2.1', opts)
  const tx = 'tx-test-1'
  return {
    root, apps, data, updates, cur, next, tx, log: join(data, 'logs', 'update.log'),
    bak: join(apps, `.MC World Launcher.mcwl-old-${tx}.app`), prep: join(apps, `.MC World Launcher.mcwl-new-${tx}.app`), journal: join(updates, 'journal'),
  }
}
type Setup = ReturnType<typeof setup>

const applyArgs = (t: Setup, over: { pid?: string; relaunch?: string; verify?: string; cur?: string; staged?: string; tx?: string; protect?: string[] } = {}) => [
  script, 'apply', over.tx ?? t.tx, over.pid ?? '999999', over.cur ?? t.cur, over.staged ?? t.next, t.updates, t.log, over.relaunch ?? '0', over.verify ?? '0', BID, '0.2.1', t.data, ...(over.protect ?? []),
]
const sh = (args: string[], env: Record<string, string> = {}) => {
  try {
    return { code: 0, out: execFileSync('/bin/sh', args, { stdio: 'pipe', env: { ...process.env, ...env } }).toString() }
  } catch (e) {
    const err = e as { status: number; stdout: Buffer }
    return { code: err.status, out: err.stdout?.toString() ?? '' }
  }
}
const version = (app: string) => readFileSync(join(app, 'Contents/Resources/version'), 'utf8')
const logOf = (t: Setup) => readFileSync(t.log, 'utf8')
const journal = (t: Setup) => Object.fromEntries(readFileSync(t.journal, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const recover = (t: Setup) => sh([script, 'recover', t.updates, t.log])
const names = (dir: string) => readdirSync(dir).sort()

describe.skipIf(!mac)('mac-apply-update.sh apply', () => {
  it('waits for the pid, swaps with verification, keeps the backup beside the app until confirmed, then finalizes', async () => {
    const t = setup({ signed: true })
    const sleeper = spawn('/bin/sleep', ['1'], { stdio: 'ignore' })
    const started = Date.now()
    const code = await new Promise<number>((done) => {
      const p = spawn('/bin/sh', applyArgs(t, { pid: String(sleeper.pid), verify: '1' }), { stdio: 'ignore' })
      p.on('exit', (c) => done(c ?? -1))
    })
    expect(code).toBe(0)
    expect(Date.now() - started).toBeGreaterThanOrEqual(800) // it did wait for the pid
    expect(version(t.cur)).toBe('0.2.1')
    expect(version(t.bak)).toBe('0.2.0')
    expect(existsSync(t.prep)).toBe(false)
    expect(journal(t)).toMatchObject({ state: 'installed', txid: t.tx, from: '0.2.0', to: '0.2.1', cur: t.cur, bak: t.bak })
    expect(existsSync(join(t.updates, 'lock'))).toBe(false) // released
    // finalize needs the new version's confirmation
    expect(sh([script, 'finalize', t.updates, t.log, t.tx]).out).toContain('outcome=none')
    expect(existsSync(t.bak)).toBe(true)
    writeFileSync(join(t.updates, `confirmed-${t.tx}`), '')
    expect(sh([script, 'finalize', t.updates, t.log, 'another-tx']).out).toContain('outcome=none') // wrong transaction
    expect(sh([script, 'finalize', t.updates, t.log, t.tx]).out).toContain('outcome=confirmed')
    expect(names(t.apps)).toEqual(['MC World Launcher.app'])
    expect(existsSync(t.journal)).toBe(false)
    expect(logOf(t)).toContain('update installed')
  })

  it('a broken staged bundle never touches the installed app (rejected before the first rename)', () => {
    const t = setup({ signed: true })
    writeFileSync(join(t.next, 'Contents/Resources/version'), 'tampered after signing') // breaks the seal
    const r = sh(applyArgs(t, { verify: '1' }))
    expect(r.code).toBe(1)
    expect(version(t.cur)).toBe('0.2.0')
    expect(names(t.apps)).toEqual(['MC World Launcher.app']) // no copy, no backup left behind
    expect(logOf(t)).toContain('does not verify')
    expect(journal(t)).toMatchObject({ state: 'aborted' })
    expect(recover(t).out).toContain('outcome=rolled-back')
    expect(existsSync(t.journal)).toBe(false)
  })

  it('a staged bundle with another bundle id is rejected', () => {
    const t = setup({ signed: true })
    const evil = fakeApp(join(t.updates, 'evil'), 'MC World Launcher.app', '0.2.1', { signed: true, id: 'com.evil.app' })
    expect(sh(applyArgs(t, { verify: '1', staged: evil })).code).toBe(1)
    expect(version(t.cur)).toBe('0.2.0')
    expect(logOf(t)).toContain('unexpected bundle id')
  })

  it('rolls back to the previous version when the new one never confirms a healthy start (relaunch)', () => {
    const t = setup({ signed: true })
    const r = sh(applyArgs(t, { relaunch: '1', verify: '1' }), { MCWL_UPDATE_HEALTH_WAIT: '2' })
    expect(r.code).toBe(1)
    expect(version(t.cur)).toBe('0.2.0')
    expect(names(t.apps)).toEqual(['MC World Launcher.app'])
    const log = logOf(t)
    expect(log).toContain('ROLLBACK: the new version did not confirm a healthy start')
    expect(log).toContain('rollback done: previous version restored')
    expect(journal(t)).toMatchObject({ state: 'rolled-back' })
    expect(recover(t).out).toContain('outcome=rolled-back') // the next start consumes it
  })

  it('with a confirmation the backup is deleted by the helper itself (relaunch)', () => {
    const t = setup({ signed: true })
    writeFileSync(join(t.updates, `confirmed-${t.tx}`), '')
    const r = sh(applyArgs(t, { relaunch: '1', verify: '1' }), { MCWL_UPDATE_HEALTH_WAIT: '5' })
    expect(r.code).toBe(0)
    expect(version(t.cur)).toBe('0.2.1')
    expect(names(t.apps)).toEqual(['MC World Launcher.app'])
    expect(existsSync(t.journal)).toBe(false)
  })

  it('refuses when the installed app or its folder is no longer writable', () => {
    const t = setup()
    chmodSync(t.apps, 0o555)
    try {
      expect(sh(applyArgs(t)).code).toBe(1)
    } finally {
      chmodSync(t.apps, 0o755)
    }
    expect(version(t.cur)).toBe('0.2.0')
    expect(logOf(t)).toContain('no longer writable')
  })

  it('does not run while another live process owns the lock', () => {
    const t = setup()
    mkdirSync(join(t.updates, 'lock'))
    writeFileSync(join(t.updates, 'lock', 'pid'), `${process.pid}\n`)
    expect(sh(applyArgs(t)).code).toBe(1)
    expect(version(t.cur)).toBe('0.2.0')
    expect(logOf(t)).toContain('another update owns the lock')
    expect(existsSync(join(t.updates, 'lock'))).toBe(true) // not ours to remove
  })

  it('takes over the lock of an owner that is gone', () => {
    const t = setup()
    mkdirSync(join(t.updates, 'lock'))
    writeFileSync(join(t.updates, 'lock', 'pid'), '999998\n')
    expect(sh(applyArgs(t)).code).toBe(0)
    expect(version(t.cur)).toBe('0.2.1')
  })

  it.each([
    ['a bad pid', (t: Setup) => applyArgs(t, { pid: 'x1' })],
    ['a bad transaction id', (t: Setup) => applyArgs(t, { tx: 'a/../b' })],
    ['a relative path', (t: Setup) => applyArgs(t, { cur: 'Applications/MC World Launcher.app' })],
    ['a path with ..', (t: Setup) => applyArgs(t, { cur: `${t.apps}/../Applications/MC World Launcher.app` })],
    ['a path with a newline', (t: Setup) => applyArgs(t, { cur: `${t.cur}\nx.app` })],
    ['not an app', (t: Setup) => applyArgs(t, { cur: t.apps })],
    ['a staged app outside the updates folder', (t: Setup) => applyArgs(t, { staged: fakeApp(t.root, 'Other.app', '0.2.1') })],
    ['an app that contains a protected folder', (t: Setup) => applyArgs(t, { protect: [join(t.cur, 'Contents')] })],
    ['an app inside a protected folder', (t: Setup) => applyArgs(t, { protect: [t.apps] })],
    ['an outer folder that only contains the launcher', (t: Setup) => { const outer = join(t.apps, 'Archive.app'); mkdirSync(outer); return applyArgs(t, { cur: outer }) }],
  ])('refuses %s without touching anything', (_n, args) => {
    const t = setup()
    expect(sh(args(t)).code).toBe(2)
    expect(version(t.cur)).toBe('0.2.0')
    expect(existsSync(t.journal)).toBe(false)
    expect(names(t.apps).filter((n) => n.startsWith('.'))).toEqual([])
  })
})

describe.skipIf(!mac)('mac-apply-update.sh recover (interrupted transactions)', () => {
  /** What the helper leaves behind when it is killed at the given point; the names and the journal are the ones `apply` writes. */
  function interrupted(t: Setup, at: 'prepared' | 'between-moves' | 'after-both-moves', state = 'swapping') {
    mkdirSync(t.updates, { recursive: true })
    execFileSync('/usr/bin/ditto', [t.next, t.prep])
    writeFileSync(t.journal, `txid=${t.tx}\nstate=${state}\ncur=${t.cur}\nbak=${t.bak}\nnew=${t.prep}\nfrom=0.2.0\nto=0.2.1\n`)
    if (at === 'prepared') return
    renameSync(t.cur, t.bak) // first move done
    if (at === 'between-moves') return
    renameSync(t.prep, t.cur) // second move done
  }

  it('between the two moves: the installed path is empty, the previous app is put back', () => {
    const t = setup()
    interrupted(t, 'between-moves')
    expect(existsSync(t.cur)).toBe(false) // the app is really gone at this point
    const r = recover(t)
    expect(r.out).toContain('outcome=rolled-back')
    expect(version(t.cur)).toBe('0.2.0')
    expect(names(t.apps)).toEqual(['MC World Launcher.app']) // backup and prepared copy gone
    expect(existsSync(t.journal)).toBe(false)
    expect(logOf(t)).toContain('the previous app was put back')
  })

  it('before the first move: nothing was replaced, the prepared copy is deleted', () => {
    const t = setup()
    interrupted(t, 'prepared')
    expect(recover(t).out).toContain('outcome=rolled-back')
    expect(version(t.cur)).toBe('0.2.0')
    expect(names(t.apps)).toEqual(['MC World Launcher.app'])
  })

  it('after both moves but before the journal said so: reported as installed, backup kept until confirmed', () => {
    const t = setup()
    interrupted(t, 'after-both-moves')
    expect(recover(t).out).toContain('outcome=installed')
    expect(version(t.cur)).toBe('0.2.1')
    expect(version(t.bak)).toBe('0.2.0')
    expect(journal(t).state).toBe('installed')
  })

  it('never deletes the backup of another copy: with the app in place and the state installed it only reports', () => {
    const t = setup()
    interrupted(t, 'after-both-moves', 'installed')
    expect(recover(t).out).toContain('outcome=installed')
    expect(existsSync(t.bak)).toBe(true)
  })

  it('a live helper owns the lock → busy, nothing is touched', () => {
    const t = setup()
    interrupted(t, 'between-moves')
    mkdirSync(join(t.updates, 'lock'))
    writeFileSync(join(t.updates, 'lock', 'pid'), `${process.pid}\n`)
    expect(recover(t).out).toContain('outcome=busy')
    expect(existsSync(t.cur)).toBe(false)
    expect(existsSync(t.bak)).toBe(true)
  })

  it('a stale lock does not block recovery', () => {
    const t = setup()
    interrupted(t, 'between-moves')
    mkdirSync(join(t.updates, 'lock'))
    writeFileSync(join(t.updates, 'lock', 'pid'), '999998\n')
    expect(recover(t).out).toContain('outcome=rolled-back')
    expect(version(t.cur)).toBe('0.2.0')
  })

  it('no journal: nothing to do; unreadable journal: stuck, files untouched', () => {
    const t = setup()
    expect(recover(t).out).toContain('outcome=none')
    writeFileSync(t.journal, 'txid=../../etc\nstate=swapping\ncur=relative\n')
    expect(recover(t).out).toContain('outcome=stuck')
    expect(version(t.cur)).toBe('0.2.0')
  })
})

describe.skipIf(!mac)('mac-apply-update.sh usage', () => {
  it('rejects unknown commands', () => {
    expect(sh([script, 'nope']).code).toBe(2)
    expect(sh([script]).code).toBe(2)
  })
})
