/** The latest start of the game as the mods see it (JoinModFiles). */
export interface ModBlame {
  culprit(log: readonly string[]): string | null
  turnOff(log: readonly string[]): Promise<void>
  /** Whether the latest start was the first one after an update that can be taken back. */
  updated?(): boolean
  /** The latest start has been a success. */
  works?(): void
}

/** The game is on the screen: whatever happens later is not a failed start. */
const STARTED = /Sound engine started|Starting integrated minecraft server|\bConnecting to [^\s,]+, \d+/
const MAX_LINES = 20_000

/** Finds the mod that did not let the game start. Says nothing when the log does not name exactly one. */
export class BrokenMod {
  private log: string[] = []
  private over = true

  constructor(private readonly mods: ModBlame) {}

  /** `modded` — with the mods of the player. */
  starting(modded = true): void {
    this.log = []
    this.over = !modded
  }

  gameLine(line: string): void {
    if (this.over) return
    const works = STARTED.test(line)
    if (works) this.mods.works?.()
    this.over = works || this.log.length >= MAX_LINES
    if (this.over) this.log = []
    else this.log.push(line)
  }

  /** After the game has ended with an error. */
  failure(): { mod: string | null; updated: boolean } {
    const updated = !this.over && this.mods.updated?.() === true
    this.over = true
    return { mod: this.mods.culprit(this.log), updated }
  }

  turnOff(): Promise<void> {
    return this.mods.turnOff(this.log)
  }
}
