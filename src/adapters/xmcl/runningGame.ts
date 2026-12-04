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

const inspectWindowsProcess: ProcessInspector = (pid) =>
  new Promise((resolve) => {
    const powershell = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      `$proc = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'`,
      'if ($proc.CommandLine -and $proc.CreationDate) {',
      '  @{ started = $proc.CreationDate.ToUniversalTime().Ticks.ToString(); command = $proc.CommandLine } | ConvertTo-Json -Compress',
      '}',
    ].join('\n')
    // A cold PowerShell/CIM start can take several seconds on a busy machine.
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15_000, windowsHide: true }, (err, stdout) => {
      if (err || !stdout.trim()) return resolve(null)
      try {
        const info = JSON.parse(stdout) as { started?: unknown; command?: unknown }
        resolve(typeof info.started === 'string' && typeof info.command === 'string' ? { started: info.started, command: info.command } : null)
      } catch {
        resolve(null)
      }
    })
  })

/** Identity of a live process: its start time and command line. */
export const inspectProcess: ProcessInspector = async (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  if (process.platform === 'win32') return inspectWindowsProcess(pid)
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
