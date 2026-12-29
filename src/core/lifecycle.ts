import { publicError } from '@shared/errors'
import type { ErrorCode } from '@shared/errors'
import { BUSY_KINDS } from '@shared/lifecycle'
import type { GameEvent, GameState, InstallProgress } from '@shared/lifecycle'

/**
 * Outcome of feeding an event the current state does not accept:
 * - `REJECTED`: the user asked for something the busy state forbids (PLAY/INSTALL while busy → ALREADY_RUNNING).
 * - `IGNORED`: a stale or irrelevant event (late PROGRESS after a cancel, STARTED in idle, ...). State is unchanged.
 */
export type LifecycleEffect = { type: 'REJECTED'; code: Extract<ErrorCode, 'ALREADY_RUNNING'> } | { type: 'IGNORED'; event: GameEvent['type'] }

export interface Transition {
  state: GameState
  effect: LifecycleEffect | null
}

const ok = (state: GameState): Transition => ({ state, effect: null })
const ignored = (state: GameState, event: GameEvent): Transition => ({ state, effect: { type: 'IGNORED', event: event.type } })
const rejected = (state: GameState): Transition => ({ state, effect: { type: 'REJECTED', code: 'ALREADY_RUNNING' } })

const checking = (thenPlay: boolean, verify: boolean): GameState => ({ kind: 'checking', thenPlay, verify })

/** First installing state: nothing downloaded yet; the Java runtime goes first (PROGRESS then reports the real step). */
function startInstalling(thenPlay: boolean): GameState {
  const initial: InstallProgress = { step: 'java', phase: 'runtime', doneBytes: 0, totalBytes: null, doneFiles: 0, totalFiles: null }
  return { kind: 'installing', thenPlay, ...initial }
}

export const isBusy = (state: GameState): boolean => BUSY_KINDS.includes(state.kind)

/**
 * Pure lifecycle reducer (spec §7, ARCHITECTURE §5.1). The controller performs the side effect that matches the
 * state it lands in (`checking` → diagnose, `installing` → install, `launching` → start the process, ...).
 */
export function reduce(state: GameState, event: GameEvent): Transition {
  switch (event.type) {
    case 'CHECK':
      // Any idle/error state. Busy states and a check already underway (it may carry thenPlay) are left alone.
      return isBusy(state) || state.kind === 'checking' ? ignored(state, event) : ok(checking(false, false))

    case 'CHECKED': {
      if (state.kind !== 'checking') return ignored(state, event)
      const installed = event.status === 'installed'
      if (state.verify && !installed) {
        // The install finished but diagnose still reports problems.
        return ok({ kind: 'error', error: publicError('INSTALL_INCOMPLETE'), retry: 'install' })
      }
      if (state.thenPlay) return ok(installed ? { kind: 'launching' } : startInstalling(true))
      return ok({ kind: 'idle', install: event.status })
    }

    case 'INSTALL':
      if (isBusy(state)) return rejected(state)
      if (state.kind === 'idle' || state.kind === 'error') return ok(startInstalling(false))
      return ignored(state, event) // checking: the UI keeps the button disabled

    case 'PLAY':
      if (isBusy(state)) return rejected(state)
      if (state.kind === 'idle') {
        if (state.install === 'installed') return ok({ kind: 'launching' })
        if (state.install === 'unknown') return ok(checking(true, false))
        return ok(startInstalling(true)) // missing | partial
      }
      if (state.kind === 'error') return ok(checking(true, false)) // install status after a failure is unknown: re-check, then play
      return ignored(state, event) // checking

    case 'PLAY_WORLD':
      if (isBusy(state) || (state.kind === 'checking' && state.thenPlay)) return rejected(state)
      return ok(checking(true, false))

    case 'PROGRESS':
      // Late progress after CANCEL / FAIL must not resurrect the installing state.
      return state.kind === 'installing' ? ok({ ...event.progress, kind: 'installing', thenPlay: state.thenPlay }) : ignored(state, event)

    case 'INSTALLED':
      return state.kind === 'installing' ? ok(checking(state.thenPlay, true)) : ignored(state, event)

    case 'CANCEL':
      // Partial files stay; the re-check reports idle{partial | missing}.
      return state.kind === 'installing' ? ok(checking(false, false)) : ignored(state, event)

    case 'PREPARING':
      return state.kind === 'launching' ? ok({ kind: 'launching', ...(event.progress === null ? {} : { progress: event.progress }) }) : ignored(state, event)

    case 'STARTED':
      return state.kind === 'launching' ? ok({ kind: 'running', pid: event.pid, startedAt: event.startedAt }) : ignored(state, event)

    case 'STOP':
      return state.kind === 'running' ? ok({ kind: 'stopping' }) : ignored(state, event)

    case 'EXITED': {
      if (state.kind === 'stopping') return ok({ kind: 'idle', install: 'installed' }) // the user stopped it: any exit code is fine
      if (state.kind === 'running' || state.kind === 'launching') {
        if (event.code === 0) return ok({ kind: 'idle', install: 'installed' })
        const params = event.code === null ? undefined : { code: event.code }
        const error = event.updated ? publicError('UPDATE_FAILED', params) : event.mod === undefined ? publicError('GAME_CRASHED', params) : publicError('MOD_FAILED', { name: event.mod })
        if (event.code === null) error.details = 'The game process ended without an exit code'
        return ok({ kind: 'error', error, retry: event.retryable === false ? null : 'play' })
      }
      return ignored(state, event)
    }

    case 'FAIL':
      return ok({ kind: 'error', error: event.error, retry: event.retry })

    case 'RETRY': {
      if (state.kind !== 'error' || state.retry === null) return ignored(state, event)
      switch (state.retry) {
        case 'check':
          return ok(checking(false, false))
        case 'install':
          return ok(startInstalling(false))
        case 'play':
          return ok(checking(true, false))
      }
    }
  }
}
