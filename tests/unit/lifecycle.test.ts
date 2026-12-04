import { describe, expect, it } from 'vitest'
import { isBusy, reduce } from '../../src/core/lifecycle'
import { publicError } from '../../src/shared/errors'
import { INITIAL_GAME_STATE } from '../../src/shared/lifecycle'
import type { GameEvent, GameState, InstallProgress } from '../../src/shared/lifecycle'

const progress: InstallProgress = { step: 'game', phase: 'libraries', doneBytes: 10, totalBytes: 100, doneFiles: 1, totalFiles: 5 }
const idle = (install: 'unknown' | 'installed' | 'missing' | 'partial'): GameState => ({ kind: 'idle', install })
const installing = (thenPlay: boolean): GameState => ({ kind: 'installing', thenPlay, ...progress })
const running: GameState = { kind: 'running', pid: 42, startedAt: 1000 }
const err = (retry: 'check' | 'install' | 'play' | null): GameState => ({ kind: 'error', error: publicError('DOWNLOAD_FAILED'), retry })

function run(start: GameState, ...events: GameEvent[]): GameState {
  return events.reduce((s, e) => reduce(s, e).state, start)
}

describe('A§5.1 transition table', () => {
  it('starts in idle/unknown', () => {
    expect(INITIAL_GAME_STATE).toEqual(idle('unknown'))
  })

  it('CHECK from idle and error → checking', () => {
    expect(reduce(idle('unknown'), { type: 'CHECK' }).state).toEqual({ kind: 'checking', thenPlay: false, verify: false })
    expect(reduce(err('check'), { type: 'CHECK' }).state.kind).toBe('checking')
  })

  it('CHECK in busy states and while already checking is ignored (keeps thenPlay)', () => {
    for (const s of [installing(false), { kind: 'launching' } as GameState, running, { kind: 'stopping' } as GameState]) {
      expect(reduce(s, { type: 'CHECK' })).toEqual({ state: s, effect: { type: 'IGNORED', event: 'CHECK' } })
    }
    const playChecking: GameState = { kind: 'checking', thenPlay: true, verify: false }
    expect(reduce(playChecking, { type: 'CHECK' }).state).toBe(playChecking)
  })

  it('CHECKED(status) → idle{status} (uses the diagnosed status)', () => {
    for (const status of ['installed', 'missing', 'partial', 'unknown'] as const) {
      expect(run({ kind: 'checking', thenPlay: false, verify: false }, { type: 'CHECKED', status })).toEqual(idle(status))
    }
  })

  it('CHECKED outside checking is ignored', () => {
    expect(reduce(idle('missing'), { type: 'CHECKED', status: 'installed' }).effect).toEqual({ type: 'IGNORED', event: 'CHECKED' })
  })

  it('INSTALL from idle and error → installing (java first), without thenPlay', () => {
    for (const s of [idle('missing'), idle('partial'), err('install')]) {
      const next = reduce(s, { type: 'INSTALL' }).state
      expect(next).toMatchObject({ kind: 'installing', thenPlay: false, step: 'java', phase: 'runtime', doneBytes: 0, totalBytes: null })
    }
  })

  it('PLAY with install ≠ installed → installing and remembers thenPlay', () => {
    expect(reduce(idle('missing'), { type: 'PLAY' }).state).toMatchObject({ kind: 'installing', thenPlay: true })
    expect(reduce(idle('partial'), { type: 'PLAY' }).state).toMatchObject({ kind: 'installing', thenPlay: true })
  })

  it('PLAY with unknown status or from error re-checks first, then plays', () => {
    expect(reduce(idle('unknown'), { type: 'PLAY' }).state).toEqual({ kind: 'checking', thenPlay: true, verify: false })
    expect(reduce(err('play'), { type: 'PLAY' }).state).toEqual({ kind: 'checking', thenPlay: true, verify: false })
    expect(run(idle('unknown'), { type: 'PLAY' }, { type: 'CHECKED', status: 'installed' })).toEqual({ kind: 'launching' })
    expect(run(idle('unknown'), { type: 'PLAY' }, { type: 'CHECKED', status: 'missing' })).toMatchObject({ kind: 'installing', thenPlay: true })
  })

  it('PLAY from idle{installed} → launching', () => {
    expect(reduce(idle('installed'), { type: 'PLAY' }).state).toEqual({ kind: 'launching' })
  })

  it('PLAY / INSTALL while checking is ignored (not rejected)', () => {
    const s: GameState = { kind: 'checking', thenPlay: false, verify: false }
    expect(reduce(s, { type: 'PLAY' })).toEqual({ state: s, effect: { type: 'IGNORED', event: 'PLAY' } })
    expect(reduce(s, { type: 'INSTALL' })).toEqual({ state: s, effect: { type: 'IGNORED', event: 'INSTALL' } })
  })

  it('PROGRESS updates installing and keeps thenPlay', () => {
    const next = reduce(installing(true), { type: 'PROGRESS', progress: { ...progress, doneBytes: 55, phase: 'assets' } }).state
    expect(next).toMatchObject({ kind: 'installing', thenPlay: true, doneBytes: 55, phase: 'assets', step: 'game' })
  })

  it('late PROGRESS after leaving installing is ignored', () => {
    const s = idle('partial')
    expect(reduce(s, { type: 'PROGRESS', progress })).toEqual({ state: s, effect: { type: 'IGNORED', event: 'PROGRESS' } })
  })

  it('INSTALLED → checking (verify), then idle{installed} or launching when thenPlay', () => {
    expect(reduce(installing(false), { type: 'INSTALLED' }).state).toEqual({ kind: 'checking', thenPlay: false, verify: true })
    expect(run(installing(false), { type: 'INSTALLED' }, { type: 'CHECKED', status: 'installed' })).toEqual(idle('installed'))
    expect(run(installing(true), { type: 'INSTALLED' }, { type: 'CHECKED', status: 'installed' })).toEqual({ kind: 'launching' })
  })

  it('INSTALLED then CHECKED(≠installed) → error INSTALL_INCOMPLETE with retry install', () => {
    for (const status of ['partial', 'missing'] as const) {
      const s = run(installing(true), { type: 'INSTALLED' }, { type: 'CHECKED', status })
      expect(s).toMatchObject({ kind: 'error', retry: 'install', error: { code: 'INSTALL_INCOMPLETE' } })
    }
  })

  it('cancel during installing ends in checking, then idle with the diagnosed status', () => {
    const s = reduce(installing(true), { type: 'CANCEL' }).state
    expect(s).toEqual({ kind: 'checking', thenPlay: false, verify: false })
    expect(run(s, { type: 'CHECKED', status: 'partial' })).toEqual(idle('partial'))
    expect(run(s, { type: 'CHECKED', status: 'missing' })).toEqual(idle('missing'))
  })

  it('CANCEL outside installing is ignored', () => {
    expect(reduce(running, { type: 'CANCEL' }).effect).toEqual({ type: 'IGNORED', event: 'CANCEL' })
  })

  it('STARTED(pid) → running only from launching', () => {
    expect(reduce({ kind: 'launching' }, { type: 'STARTED', pid: 7, startedAt: 5 }).state).toEqual({ kind: 'running', pid: 7, startedAt: 5 })
    expect(reduce(idle('installed'), { type: 'STARTED', pid: 7, startedAt: 5 }).effect?.type).toBe('IGNORED')
  })

  it('STOP → stopping from running only', () => {
    expect(reduce(running, { type: 'STOP' }).state).toEqual({ kind: 'stopping' })
    expect(reduce(idle('installed'), { type: 'STOP' }).effect?.type).toBe('IGNORED')
  })

  it('EXITED(0) while running → idle{installed}', () => {
    expect(reduce(running, { type: 'EXITED', code: 0 }).state).toEqual(idle('installed'))
  })

  it('EXITED(0) after STOP → idle{installed}; so does a SIGTERM exit code', () => {
    expect(run(running, { type: 'STOP' }, { type: 'EXITED', code: 0 })).toEqual(idle('installed'))
    expect(run(running, { type: 'STOP' }, { type: 'EXITED', code: 143 })).toEqual(idle('installed'))
    expect(run(running, { type: 'STOP' }, { type: 'EXITED', code: null })).toEqual(idle('installed'))
  })

  it('EXITED(1) while running → error{GAME_CRASHED, retry: play} with the exit code', () => {
    expect(reduce(running, { type: 'EXITED', code: 1 }).state).toMatchObject({
      kind: 'error',
      retry: 'play',
      error: { code: 'GAME_CRASHED', params: { code: 1 } },
    })
  })

  it('EXITED(null) while running is a crash without a code; EXITED while launching is handled like running', () => {
    expect(reduce(running, { type: 'EXITED', code: null }).state).toMatchObject({ kind: 'error', error: { code: 'GAME_CRASHED' } })
    expect(reduce({ kind: 'launching' }, { type: 'EXITED', code: 3 }).state).toMatchObject({ kind: 'error', error: { code: 'GAME_CRASHED' } })
    expect(reduce({ kind: 'launching' }, { type: 'EXITED', code: 0 }).state).toEqual(idle('installed'))
  })

  it('EXITED outside running/stopping/launching is ignored', () => {
    expect(reduce(idle('installed'), { type: 'EXITED', code: 1 }).effect?.type).toBe('IGNORED')
  })

  it('FAIL from any state → error with the given retry', () => {
    const error = publicError('NETWORK_OFFLINE')
    for (const s of [idle('missing'), { kind: 'checking', thenPlay: false, verify: false } as GameState, installing(true), { kind: 'launching' } as GameState, running, { kind: 'stopping' } as GameState, err(null)]) {
      expect(reduce(s, { type: 'FAIL', error, retry: 'install' }).state).toEqual({ kind: 'error', error, retry: 'install' })
    }
  })

  it('RETRY runs the step named by retry', () => {
    expect(reduce(err('check'), { type: 'RETRY' }).state).toEqual({ kind: 'checking', thenPlay: false, verify: false })
    expect(reduce(err('install'), { type: 'RETRY' }).state).toMatchObject({ kind: 'installing', thenPlay: false })
    expect(reduce(err('play'), { type: 'RETRY' }).state).toEqual({ kind: 'checking', thenPlay: true, verify: false })
  })

  it('RETRY with retry=null or outside error is ignored', () => {
    expect(reduce(err(null), { type: 'RETRY' }).effect?.type).toBe('IGNORED')
    expect(reduce(idle('missing'), { type: 'RETRY' }).effect?.type).toBe('IGNORED')
  })
})

describe('busy states reject PLAY and INSTALL with ALREADY_RUNNING', () => {
  const busy: [string, GameState][] = [
    ['installing', installing(false)],
    ['launching', { kind: 'launching' }],
    ['running', running],
    ['stopping', { kind: 'stopping' }],
  ]
  it.each(busy)('%s', (_name, s) => {
    for (const type of ['PLAY', 'INSTALL'] as const) {
      expect(reduce(s, { type })).toEqual({ state: s, effect: { type: 'REJECTED', code: 'ALREADY_RUNNING' } })
    }
    expect(isBusy(s)).toBe(true)
  })

  it('PLAY while running is rejected and the state is unchanged', () => {
    const t = reduce(running, { type: 'PLAY' })
    expect(t.state).toBe(running)
    expect(t.effect).toEqual({ type: 'REJECTED', code: 'ALREADY_RUNNING' })
  })

  it('idle, checking and error are not busy', () => {
    expect(isBusy(idle('installed'))).toBe(false)
    expect(isBusy({ kind: 'checking', thenPlay: false, verify: false })).toBe(false)
    expect(isBusy(err('check'))).toBe(false)
  })
})

describe('full flows', () => {
  it('Install and Play: idle{missing} → installing → checking → launching → running → idle', () => {
    let s: GameState = idle('missing')
    const kinds: string[] = []
    for (const e of [
      { type: 'PLAY' },
      { type: 'PROGRESS', progress: { ...progress, step: 'java', phase: 'runtime' } },
      { type: 'PROGRESS', progress },
      { type: 'INSTALLED' },
      { type: 'CHECKED', status: 'installed' },
      { type: 'STARTED', pid: 9, startedAt: 1 },
      { type: 'STOP' },
      { type: 'EXITED', code: 143 },
    ] as GameEvent[]) {
      s = reduce(s, e).state
      kinds.push(s.kind)
    }
    expect(kinds).toEqual(['installing', 'installing', 'installing', 'checking', 'launching', 'running', 'stopping', 'idle'])
    expect(s).toEqual(idle('installed'))
  })

  it('crash then retry plays again', () => {
    const s = run(running, { type: 'EXITED', code: 1 }, { type: 'RETRY' }, { type: 'CHECKED', status: 'installed' })
    expect(s).toEqual({ kind: 'launching' })
  })

  it('offline mid-install then retry resumes the install and plays', () => {
    const failed = run(installing(true), { type: 'FAIL', error: publicError('NETWORK_OFFLINE'), retry: 'play' })
    expect(failed).toMatchObject({ kind: 'error', retry: 'play' })
    expect(run(failed, { type: 'RETRY' }, { type: 'CHECKED', status: 'partial' })).toMatchObject({ kind: 'installing', thenPlay: true })
  })
})
