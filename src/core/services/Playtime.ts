import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { GameProcessHandle } from '../ports'
import { clipPlaytime, playtimeRangeSchema, playtimeTargetSchema } from '@shared/playtime'
import type { PlaytimeInterval, PlaytimeTarget, TimeRange } from '@shared/playtime'

const CHECKPOINT_MS = 5_000
const MAX_GAP_MS = 15_000
const CLOCK_TOLERANCE_MS = 1_000

const sessionSchema = z.strictObject({
  id: z.string().min(1),
  version: z.string().min(1),
  target: playtimeTargetSchema.optional(),
  intervals: z.array(playtimeRangeSchema),
})

type Session = z.infer<typeof sessionSchema>

export const playtimeFileSchema = z.strictObject({
  schema: z.literal(1),
  sessions: z.array(sessionSchema),
})

export interface PlaytimeStore {
  load(): z.infer<typeof playtimeFileSchema>
  save(history: z.infer<typeof playtimeFileSchema>): boolean
}

interface Sample {
  wall: number
  monotonic: number
}

interface ActiveGame {
  session: Session
  handle: GameProcessHandle
  segment?: TimeRange
  last?: Sample
}

export class Playtime {
  private readonly history: ReturnType<PlaytimeStore['load']>
  private readonly active = new Set<ActiveGame>()
  private timer: ReturnType<typeof setInterval> | undefined
  private suspended = false
  private dirty = false

  constructor(
    private readonly store: PlaytimeStore,
    private readonly sample: () => Sample = () => ({ wall: Date.now(), monotonic: performance.now() }),
  ) {
    this.history = store.load()
  }

  track(handle: GameProcessHandle, version: string, target?: PlaytimeTarget, recoveredId?: string, adopted = false): string {
    const existing = recoveredId && this.history.sessions.find(({ id }) => id === recoveredId)
    const session: Session = existing || { id: randomUUID(), version, ...(target ? { target } : {}), intervals: [] }
    if (!existing) this.history.sessions.push(session)
    const game: ActiveGame = { session, handle }
    this.active.add(game)
    this.checkpoint()
    if (!this.timer) this.timer = setInterval(() => this.checkpoint(), CHECKPOINT_MS).unref()

    const onExit = () => {
      // A child gives us an exit event. For an adopted PID, polling only tells us it is already gone.
      if (!adopted) this.advance(game, this.sample())
      this.active.delete(game)
      if (!this.active.size) {
        clearInterval(this.timer)
        this.timer = undefined
      }
      this.flush()
    }
    if (handle.onProcessExit) handle.onProcessExit(onExit)
    else handle.onExit(onExit)
    return session.id
  }

  private advance(game: ActiveGame, now: Sample): void {
    if (this.suspended) return
    const elapsed = now.wall - (game.last?.wall ?? now.wall)
    const monotonic = now.monotonic - (game.last?.monotonic ?? now.monotonic)
    if (!game.segment || elapsed < 0 || monotonic < 0 || monotonic > MAX_GAP_MS ||
        Math.abs(elapsed - monotonic) > CLOCK_TOLERANCE_MS) {
      // After a stall or wall-clock change the gap is unconfirmed. Keep the last durable end.
      game.segment = { start: now.wall, end: now.wall }
      game.session.intervals.push(game.segment)
      this.dirty = true
    } else if (elapsed > 0) {
      game.segment.end = now.wall
      this.dirty = true
    }
    game.last = now
  }

  checkpoint(): void {
    const now = this.sample()
    for (const game of this.active) {
      if (game.handle.isAlive?.() !== false) this.advance(game, now)
    }
    this.flush()
  }

  suspend(): void {
    // The event may be delivered late. End at the last checkpoint and start afresh on resume.
    this.suspended = true
    for (const game of this.active) {
      delete game.segment
      delete game.last
    }
    this.flush()
  }

  resume(): void {
    if (!this.suspended) return
    this.suspended = false
    this.checkpoint()
  }

  intervals(range: TimeRange): PlaytimeInterval[] {
    this.checkpoint()
    return this.history.sessions.flatMap(({ id, version, target, intervals }) => intervals.flatMap((interval) => {
      const clipped = clipPlaytime(interval, range)
      return clipped ? [{ ...clipped, sessionId: id, version, ...(target ? { target } : {}) }] : []
    }))
  }

  private flush(): void {
    if (!this.dirty) return
    this.dirty = !this.store.save(this.history)
  }
}
