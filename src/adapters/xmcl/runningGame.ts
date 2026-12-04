import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { GameProcessHandle } from '@core/ports'
import type { RunningGameRecord, RunningGameRegistry, ProcessInspector } from '@core/services/LaunchService'

/** `running-game.json` in the launcher's data dir: which game process this launcher started and is still responsible for. */
export class FileRunningGameRegistry implements RunningGameRegistry {
  constructor(private readonly file: string) {}

  save(record: RunningGameRecord): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(record))
      renameSync(tmp, this.file)
    } catch {
      // Without the record a restarted launcher cannot find the game; the game itself is unaffected.
    }
  }

  load(): RunningGameRecord | null {
    try {
      const r = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<RunningGameRecord>
      return typeof r.pid === 'number' && typeof r.javaPath === 'string' && typeof r.gameDir === 'string' && typeof r.versionId === 'string'
        ? { pid: r.pid, startedAt: Number(r.startedAt ?? 0), versionId: r.versionId, javaPath: r.javaPath, gameDir: r.gameDir, processStart: String(r.processStart ?? '') }
        : null
    } catch {
      return null
    }
  }

  clear(): void {
    rmSync(this.file, { force: true })
  }
}

const ps = (pid: number, column: 'lstart' | 'command'): Promise<string | null> =>
  new Promise((resolve) => {
    execFile('ps', ['-p', String(pid), '-o', `${column}=`], { timeout: 5000 }, (err, stdout) => resolve(err ? null : stdout.trim() || null))
  })

/** Identity of a live process (`ps`, macOS/Linux): its start time and command line, or null when it does not exist. */
export const inspectProcess: ProcessInspector = async (pid) => {
  const [started, command] = await Promise.all([ps(pid, 'lstart'), ps(pid, 'command')])
  return started && command ? { started, command } : null
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * A handle for a game process that an earlier launcher run started: there is no pipe to read any more, so output is
 * unavailable, exit is detected by polling and its exit code is unknown (reported as 0: a normal close).
 */
export function adoptGameProcess(pid: number, pollMs = 500, alive: (pid: number) => boolean = isAlive): GameProcessHandle {
  const exits: ((code: number | null, signal: string | null) => void)[] = []
  let gone = false
  const timer = setInterval(() => {
    if (gone || alive(pid)) return
    gone = true
    clearInterval(timer)
    for (const cb of exits) cb(0, null)
  }, pollMs)
  timer.unref()
  return {
    pid,
    onOutput() {
      /* the pipes belonged to the previous launcher process */
    },
    onExit(cb) {
      exits.push(cb)
      if (gone) cb(0, null)
    },
    kill(signal = 'SIGTERM') {
      try {
        process.kill(pid, signal)
      } catch {
        /* already gone */
      }
    },
  }
}
