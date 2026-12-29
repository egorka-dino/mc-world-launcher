import type { PublicError } from './errors'

/** Result of diagnosing the installed files (never inferred from one file, spec §7). `unknown` = not checked yet. */
export type InstallStatus = 'unknown' | 'installed' | 'missing' | 'partial'

export type InstallStep = 'java' | 'game'
export type InstallPhase = 'version' | 'libraries' | 'assets' | 'runtime'

/** Progress of one install pass. Totals are `null` while unknown (the UI then shows only counts). */
export interface InstallProgress {
  step: InstallStep
  phase: InstallPhase
  doneBytes: number
  totalBytes: number | null
  doneFiles: number
  totalFiles: number | null
}

/** What the "Повторить" button of an error does. `play` = install if needed, then launch. */
export type RetryAction = 'check' | 'install' | 'play'

/**
 * Explicit lifecycle (spec §7, ARCHITECTURE §5.1). The renderer renders this object and nothing else.
 * `thenPlay` / `verify` are bookkeeping for the reducer, not for the UI:
 * - `thenPlay`: launch the game when the work finishes (the user pressed Play).
 * - `verify`: this check follows an install, so anything but `installed` is INSTALL_INCOMPLETE.
 */
type GamePhase =
  | { kind: 'idle'; install: InstallStatus }
  | { kind: 'checking'; thenPlay: boolean; verify: boolean }
  | ({ kind: 'installing'; thenPlay: boolean } & InstallProgress)
  /** `progress` — of the update of the mods, 0..1. */
  | { kind: 'launching'; progress?: number }
  | { kind: 'running'; pid: number; startedAt: number }
  | { kind: 'stopping' }
  | { kind: 'error'; error: PublicError; retry: RetryAction | null }

/**
 * Seed launches and server plays on the server's own version (`serverVersion`) use that version without updating the
 * selected version's install status.
 */
export type GameState = GamePhase & { seedWorld?: true; serverVersion?: string }

export type GameStateKind = GameState['kind']

/** Busy states reject PLAY / INSTALL with ALREADY_RUNNING. */
export const BUSY_KINDS: readonly GameStateKind[] = ['installing', 'launching', 'running', 'stopping']

export type GameEvent =
  | { type: 'CHECK' }
  | { type: 'CHECKED'; status: InstallStatus }
  | { type: 'INSTALL' }
  | { type: 'PLAY' }
  | { type: 'PLAY_WORLD' }
  | { type: 'PROGRESS'; progress: InstallProgress }
  | { type: 'INSTALLED' }
  | { type: 'CANCEL' }
  | { type: 'PREPARING'; progress: number | null }
  | { type: 'STARTED'; pid: number; startedAt: number }
  | { type: 'STOP' }
  | { type: 'EXITED'; code: number | null; retryable?: false; /** The mod that did not let the game start. */ mod?: string; /** It was the first start after an update of the mods that can be taken back. */ updated?: true }
  | { type: 'FAIL'; error: PublicError; retry: RetryAction | null }
  | { type: 'RETRY' }

export type GameEventType = GameEvent['type']

export const INITIAL_GAME_STATE: GameState = { kind: 'idle', install: 'unknown' }
