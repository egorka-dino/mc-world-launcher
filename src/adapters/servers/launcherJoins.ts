import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeAddress, serverAddress } from '@shared/servers'
import type { LauncherServer } from '@shared/servers'
import type { GameProcessHandle, SystemInfo } from '@core/ports'

export function readQuickPlayJoin(contents: string): { address: string; playedAt: string } | undefined {
  const data: unknown = JSON.parse(contents)
  if (!Array.isArray(data) || data.length !== 1) return
  const entry: unknown = data[0]
  if (!entry || typeof entry !== 'object' || !('type' in entry) || entry.type !== 'multiplayer') return
  if (!('id' in entry) || typeof entry.id !== 'string' || !('lastPlayedTime' in entry) ||
      typeof entry.lastPlayedTime !== 'string' || !Number.isFinite(Date.parse(entry.lastPlayedTime))) return
  const address = normalizeAddress(entry.id)
  if (address) return { address, playedAt: entry.lastPlayedTime }
}

/** Best-effort telemetry based on the game's successful join record. The file lasts only for this Java process. */
export class LauncherJoins {
  constructor(private readonly options: {
    origin: string
    version: string
    os: SystemInfo['platform']
    servers: () => readonly LauncherServer[]
    /** The game has ended; `joined`: every address it got into. */
    finished?: (joined: ReadonlySet<string>) => void
    fetch?: typeof fetch
  }) {}

  async prepare(nickname: string) {
    const dir = await mkdtemp(join(tmpdir(), 'mcwl-joins-'))
    const path = join(dir, 'join.json')
    const dispose = () => rm(dir, { recursive: true, force: true }).catch(() => undefined)
    let lastJoin = ''
    const joined = new Set<string>()
    const poll = async () => {
      // The game can be writing the file while we read it. Retry on the next poll.
      const record = await readFile(path, 'utf8').then(readQuickPlayJoin).catch(() => undefined)
      if (!record) return
      joined.add(record.address)
      const key = JSON.stringify([record.address, record.playedAt])
      if (key === lastJoin) return
      const matches = this.options.servers().filter(server => serverAddress(server) === record.address)
      const server = matches[0]
      if (!server || matches.length !== 1) return
      lastJoin = key
      const url = new URL('/api/launcher/joins', this.options.origin)
      const response = await (this.options.fetch ?? fetch)(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverId: server.id, nickname, version: this.options.version, os: this.options.os }),
        signal: AbortSignal.timeout(5_000),
        redirect: 'error',
      })
      await response.body?.cancel()
    }
    const watch = (handle: GameProcessHandle) => {
      let stopped = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let pending: Promise<void> = Promise.resolve()
      const schedule = () => {
        timer = setTimeout(() => {
          pending = poll().catch(() => undefined).then(() => { if (!stopped) schedule() })
        }, 2_000).unref()
      }
      schedule()
      handle.onExit(() => {
        stopped = true
        clearTimeout(timer)
        void pending.then(poll).catch(() => undefined).finally(() => {
          this.options.finished?.(joined)
          return dispose()
        })
      })
    }
    return { path, watch, dispose }
  }
}
