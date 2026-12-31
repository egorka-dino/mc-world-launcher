import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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
        ? { pid: r.pid, startedAt: Number(r.startedAt ?? 0), versionId: r.versionId, javaPath: r.javaPath, gameDir: r.gameDir, processStart: String(r.processStart ?? ''),
            ...(typeof r.playtimeId === 'string' ? { playtimeId: r.playtimeId } : {}) }
        : null
    } catch {
      return null
    }
  }

  clear(): void {
    rmSync(this.file, { force: true })
  }
}

const ps = (pid: number, column: 'lstart' | 'command', utc = false): Promise<string | null> =>
  new Promise((resolve) => {
    execFile('ps', ['-p', String(pid), '-o', `${column}=`], { timeout: 5000, ...(utc ? { env: { ...process.env, TZ: 'UTC0', LC_ALL: 'C' } } : {}) }, (err, stdout) => resolve(err ? null : stdout.trim() || null))
  })

/**
 * Windows: start time and command line from CIM. The first CIM query on a machine (WMI provider host not yet running, PowerShell
 * not yet in the file cache) can take well over 10 s on a busy PC, e.g. while Minecraft itself is loading. A query that times out
 * or fails rejects (identity unknown); only an answer without the process resolves null (not running).
 */
const inspectWindowsProcess = (pid: number, timeoutMs: number): Promise<{ started: string; command: string } | null> =>
  new Promise((resolve, reject) => {
    const powershell = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      `$proc = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'`,
      'if ($proc.CommandLine -and $proc.CreationDate) {',
      '  @{ started = $proc.CreationDate.ToUniversalTime().Ticks.ToString(); command = $proc.CommandLine } | ConvertTo-Json -Compress',
      '}',
    ].join('\n')
    const t0 = Date.now()
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`process lookup failed after ${Date.now() - t0} ms: ${err.killed ? 'timed out' : err.message} ${String(stderr).trim()}`.trim()))
      if (!stdout.trim()) return resolve(null)
      try {
        const info = JSON.parse(stdout) as { started?: unknown; command?: unknown }
        resolve(typeof info.started === 'string' && typeof info.command === 'string' ? { started: info.started, command: info.command } : null)
      } catch {
        reject(new Error(`process lookup returned unreadable output: ${stdout.slice(0, 200)}`))
      }
    })
  })

/**
 * Retries a lookup that failed (rejected) after a short backoff; a definite answer (info or null) is returned at once. The last
 * failure is rethrown, so the caller can tell "not running" from "could not check".
 */
export function retryingInspector(inner: ProcessInspector, delaysMs: readonly number[], sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): ProcessInspector {
  return async (pid, includeLegacyStart) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await inner(pid, includeLegacyStart)
      } catch (e) {
        const delay = delaysMs[attempt]
        if (delay === undefined) throw e
        await sleep(delay)
      }
    }
  }
}

const inspectOnce: ProcessInspector = async (pid, includeLegacyStart) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  if (process.platform === 'win32') return inspectWindowsProcess(pid, 20_000)
  // ps formats lstart in the current time zone. Keep new process identities stable across zone changes.
  const [started, command, legacyStarted] = await Promise.all([
    ps(pid, 'lstart', true), ps(pid, 'command'), includeLegacyStart ? ps(pid, 'lstart') : null,
  ])
  return started && command ? { started: `UTC:${started}`, command, ...(legacyStarted ? { legacyStarted } : {}) } : null
}

/** Identity of a live process: its start time and command line. Null: no such process. Rejects: could not be checked. */
export const inspectProcess: ProcessInspector = retryingInspector(inspectOnce, [1000, 3000])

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
    isAlive: () => !gone && alive(pid),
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
