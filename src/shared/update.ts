import { z } from 'zod'

/** Launcher self-update errors. They are not game errors: they never block Play and never use the error banner. */
export const UPDATE_ERROR_CODES = ['UPDATE_CHECK_FAILED', 'UPDATE_DOWNLOAD_FAILED', 'UPDATE_APPLY_FAILED'] as const
export type UpdateErrorCode = (typeof UPDATE_ERROR_CODES)[number]

export type UpdateState =
  /** Nothing known yet, or up to date. */
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'downloading'; version: string; percent: number }
  /** Downloaded and verified. */
  | { kind: 'ready'; version: string; canApplyNow: boolean }
  /** A newer version exists but this install cannot update itself: download it again. */
  | { kind: 'manual'; version: string; url: string }
  | { kind: 'error'; code: UpdateErrorCode }

export const updateStateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('idle') }),
  z.object({ kind: z.literal('checking') }),
  z.object({ kind: z.literal('downloading'), version: z.string(), percent: z.number().min(0).max(100) }),
  z.object({ kind: z.literal('ready'), version: z.string(), canApplyNow: z.boolean() }),
  z.object({ kind: z.literal('manual'), version: z.string(), url: z.string() }),
  z.object({ kind: z.literal('error'), code: z.enum(UPDATE_ERROR_CODES) }),
])

/** What the main process offers the renderer (bridge `update.*`). */
export interface UpdateController {
  state(): UpdateState
  /** Force a check now (no-op while checking or downloading). */
  check(): Promise<void>
  /** Install the downloaded update and restart. Rejects when nothing is ready. */
  apply(): Promise<void>
  subscribe(cb: (state: UpdateState) => void): () => void
  /** True while an update is being handed over (the window must not start new game work). */
  isApplying(): boolean
}
