import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { playtimeFileSchema } from '@core/services/Playtime'
import type { PlaytimeStore } from '@core/services/Playtime'

/** Private local history. No diagnostics, sync or network dependency. */
export class FilePlaytimeStore implements PlaytimeStore {
  private preservePrevious = false

  constructor(private readonly file: string) {}

  load(): ReturnType<PlaytimeStore['load']> {
    try {
      return playtimeFileSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch (error) {
      this.preservePrevious = (error as NodeJS.ErrnoException).code !== 'ENOENT'
      return { schema: 1, sessions: [] }
    }
  }

  save(history: ReturnType<PlaytimeStore['load']>): boolean {
    const dir = dirname(this.file)
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`
    try {
      mkdirSync(dir, { recursive: true })
      const fd = openSync(tmp, 'wx', 0o600)
      try {
        writeFileSync(fd, JSON.stringify(history))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      if (this.preservePrevious) {
        try {
          renameSync(this.file, `${this.file}.backup-${randomUUID()}`)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        this.preservePrevious = false
      }
      renameSync(tmp, this.file)
      return true
    } catch {
      try { rmSync(tmp, { force: true }) } catch { /* Optional history must never interrupt a game. */ }
      return false
    }
  }
}
