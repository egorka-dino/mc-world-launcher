import { randomBytes } from 'node:crypto'
import { PLAYER_RE } from '@shared/linkActions'

/** `ok` — the server performed the command; `lines` — what it said meanwhile. `timeout` — it did not answer. */
export interface CommandAnswer { state: 'ok' | 'failed' | 'not-run' | 'timeout' | 'stopped'; lines: string[] }

// eslint-disable-next-line no-control-regex
const COLORS = /\u001b\[[0-9;]*m/g
/** `[12:00:01] [Server thread/INFO]: text` of vanilla and Fabric, `[12:00:01 INFO]: text` of Paper. */
const PREFIX = /^\[\d\d:\d\d:\d\d(?:\] \[[^\]]+\/| )(INFO|WARN|ERROR)\]: (?:\[Not Secure\] )?(?:System chat: )?/
const STORE = 'mcwl:result'

/** The message of a log line without its time, or null for the tail of a stack trace and other texts. */
export function messageOf(line: string): string | null {
  const text = line.replace(COLORS, '')
  const prefix = PREFIX.exec(text)
  return prefix ? text.slice(prefix[0].length) : null
}

/**
 * The console of a running server: one command at a time, each followed by a question about its result, so the answer of the server
 * is known and not guessed. Every answer is looked for at the very start of a message: a player's chat begins with `<name>` there and
 * cannot pretend to be one.
 */
export class ServerConsole {
  private queue: Promise<unknown> = Promise.resolve()
  private hear: ((message: string) => void) | null = null
  private stop: (() => void) | null = null
  private players: string[] = []

  constructor(private readonly d: { write(line: string): boolean; onPlayers(players: string[]): void; /** Somebody became an operator or is one no longer, whoever did it. */ onOperators?(): void; timeoutMs?: number | undefined }) {}

  /** A line of the server's log. */
  line(line: string): void {
    const message = messageOf(line)
    if (message === null) return
    const moved = /^([A-Za-z0-9_]{1,16})(?: \(formerly known as [A-Za-z0-9_]{1,16}\))? (joined|left) the game$/.exec(message)
    if (moved) {
      const others = this.players.filter((name) => name !== moved[1])
      this.setPlayers(moved[2] === 'joined' ? [...others, moved[1]!] : others)
    }
    if (/^[^<].*\ba server operator\b/.test(message)) this.d.onOperators?.()
    this.hear?.(message)
  }

  closed(): void {
    this.players = []
    this.stop?.()
  }

  private setPlayers(players: string[]): void {
    if (players.join() === this.players.join()) return
    this.players = players
    this.d.onPlayers([...players])
  }

  /** Asks the server itself who plays: the log could have been missed. */
  async list(): Promise<string[] | null> {
    let names: string[] | null = null
    await this.talk('list', (message) => {
      const found = /^There are \d+ of a max of \d+ players online:(.*)$/.exec(message)
      if (!found) return false
      names = found[1]!.split(',').map((n) => n.trim()).filter((n) => PLAYER_RE.test(n))
      return true
    })
    if (names) this.setPlayers(names)
    return names
  }

  /** Performs a game command; `store` learns from the game itself whether it worked. */
  async run(command: string): Promise<CommandAnswer> {
    const key = `r${randomBytes(6).toString('hex')}`
    let state: CommandAnswer['state'] = 'timeout'
    const lines = await this.talk([`execute store success storage ${STORE} ${key} byte 1 run ${command}`, `data get storage ${STORE} ${key}`], (message) => {
      const stored = /^Storage mcwl:result has the following contents: ([01])b$/.exec(message)
      if (stored) state = stored[1] === '1' ? 'ok' : 'failed'
      else if (message === `Found no elements matching ${key}`) state = 'not-run'
      else return false
      return true
    })
    if (lines === null) return { state: 'stopped', lines: [] }
    this.d.write(`data remove storage ${STORE} ${key}`)
    return { state, lines: lines.filter((l) => !/^Modified storage mcwl:result$/.test(l)) }
  }

  /** Performs a command that is not part of the game (a plugin's) or needs no result; ends when the server got to the next one. */
  async plain(command: string, until?: (message: string) => boolean): Promise<string[] | null> {
    if (until) return this.talk(command, until)
    const key = `r${randomBytes(6).toString('hex')}`
    return this.talk([command, `data get storage ${STORE} ${key}`], (message) => message === `Found no elements matching ${key}`)
  }

  /** null — the server is not running. */
  private talk(commands: string | string[], until: (message: string) => boolean): Promise<string[] | null> {
    const turn = this.queue.then(() => new Promise<string[] | null>((resolve) => {
      const lines: string[] = []
      const end = (value: string[] | null) => {
        clearTimeout(timer)
        this.hear = null
        this.stop = null
        resolve(value)
      }
      const timer = setTimeout(() => end(lines), this.d.timeoutMs ?? 20_000)
      this.stop = () => end(null)
      this.hear = (message) => {
        if (until(message)) end(lines)
        else if (lines.length < 200) lines.push(message)
      }
      for (const command of [commands].flat()) if (!this.d.write(command)) return end(null)
    }))
    this.queue = turn.catch(() => undefined)
    return turn
  }
}
