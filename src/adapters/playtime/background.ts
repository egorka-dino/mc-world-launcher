import { spawn } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { playtimeRangeSchema } from '@shared/playtime'
import type { TimeRange } from '@shared/playtime'
import type { PlaytimeBackground } from '@core/services/Playtime'
import macScript from './watch.applescript.js?raw'
import windowsScript from './watch.ps1?raw'

const ranges = z.array(playtimeRangeSchema)
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

/** The system interpreter owns only its session file. It holds no handles to the installed app. */
export class BackgroundPlaytime implements PlaytimeBackground {
  constructor(
    private readonly dir: string,
    private readonly spawnProcess: (file: string, args: string[], options: SpawnOptions) => ChildProcess = spawn,
  ) {}

  read(id: string): TimeRange[] {
    if (!UUID.test(id)) return []
    try {
      return ranges.parse(JSON.parse(readFileSync(join(this.dir, id + '.json'), 'utf8')))
    } catch {
      return []
    }
  }

  async start(pid: number, id: string, checkpoint: number, maxGap: number, tolerance: number): Promise<ChildProcess | undefined> {
    if (process.platform !== 'darwin' && process.platform !== 'win32') return
    if (!Number.isSafeInteger(pid) || pid <= 0 || !UUID.test(id)) return
    const args = [pid, id, join(this.dir, id + '.json'), checkpoint, maxGap, tolerance]
    let exited = false
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      const powershell = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const child = process.platform === 'darwin'
        ? this.spawnProcess('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macScript, '--', ...args.map(String)], {
            detached: true, stdio: 'ignore', cwd: this.dir, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
          })
        : this.spawnProcess(powershell, ['-NoProfile', '-NonInteractive', '-Command', windowsCommand], {
            detached: true, stdio: 'ignore', cwd: this.dir, windowsHide: true,
            env: {
              ...process.env,
              MCWL_PLAYTIME_ARGS: Buffer.from(JSON.stringify(args), 'utf8').toString('base64'),
              MCWL_PLAYTIME_SOURCE: Buffer.from(windowsScript, 'utf8').toString('base64'),
            },
          })
      child.once('error', () => { exited = true })
      child.once('exit', () => { exited = true })
      child.unref()
      // If the player immediately closes the app, wait for the first confirmed sample before handing off.
      const deadline = performance.now() + 25_000
      while (!exited && performance.now() < deadline && !this.read(id).length) await delay(50)
      return child
    } catch {
      // The launcher keeps its own checkpoints if the platform or the data folder is unavailable.
    }
  }
}

// Keep the command line short and independent of quoting or newlines in the trusted, bundled script.
const windowsCommand = [
  "$ErrorActionPreference = 'Stop'",
  '$settings = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MCWL_PLAYTIME_ARGS)))',
  '& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MCWL_PLAYTIME_SOURCE))))',
].join('; ')
