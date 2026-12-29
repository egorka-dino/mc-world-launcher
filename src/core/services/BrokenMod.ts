/** The latest start of the game as the mods see it (JoinModFiles). */
export interface ModBlame {
  culprit(log: readonly string[]): string | null
  turnOff(log: readonly string[]): Promise<void>
}

/** The game is on the screen: whatever happens later is not a failed start. */
const STARTED = /Sound engine started|Starting integrated minecraft server|\bConnecting to [^\s,]+, \d+/
const MAX_LINES = 20_000

/** Finds the mod that did not let the game start. Says nothing when the log does not name exactly one. */
export class BrokenMod {
  private log: string[] = []
  private over = true

  constructor(private readonly mods: ModBlame) {}

  starting(): void {
    this.log = []
    this.over = false
  }

  gameLine(line: string): void {
    if (this.over) return
    this.over = STARTED.test(line) || this.log.length >= MAX_LINES
    if (this.over) this.log = []
    else this.log.push(line)
  }

  /** After the game has ended with an error. */
  culprit(): string | null {
    this.over = true
    return this.mods.culprit(this.log)
  }

  turnOff(): Promise<void> {
    return this.mods.turnOff(this.log)
  }
}
