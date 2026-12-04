import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Clock, Logger } from '@core/ports'

export interface FileLoggerOptions {
  /** `<logs>/launcher.log`; rotated files are `launcher.1.log`, `launcher.2.log`. */
  file: string
  redact: (text: string) => string
  clock?: Clock
  maxBytes?: number
  /** Total files kept, including the live one. */
  keep?: number
}

const rotated = (file: string, n: number): string => file.replace(/\.log$/, `.${n}.log`)

/** JSON-lines logger, rotating at 5 MB and keeping 3 files. Every line passes through `redact` before it is written. */
export class FileLogger implements Logger {
  private readonly maxBytes: number
  private readonly keep: number
  private readonly clock: Clock
  private size = 0

  constructor(private readonly o: FileLoggerOptions) {
    this.maxBytes = o.maxBytes ?? 5 * 1024 * 1024
    this.keep = o.keep ?? 3
    this.clock = o.clock ?? { now: Date.now }
    mkdirSync(dirname(o.file), { recursive: true })
    this.size = existsSync(o.file) ? statSync(o.file).size : 0
  }

  info(msg: string, data?: object): void {
    this.write('info', msg, data)
  }
  warn(msg: string, data?: object): void {
    this.write('warn', msg, data)
  }
  error(msg: string, data?: object): void {
    this.write('error', msg, data)
  }

  /** Last `lines` log lines, oldest first. */
  tail(lines: number): string[] {
    try {
      return readFileSync(this.o.file, 'utf8').split('\n').filter(Boolean).slice(-lines)
    } catch {
      return []
    }
  }

  private write(level: 'info' | 'warn' | 'error', msg: string, data?: object): void {
    let line: string
    try {
      line = JSON.stringify({ t: new Date(this.clock.now()).toISOString(), level, msg, ...(data ? { data } : {}) })
    } catch {
      line = JSON.stringify({ t: new Date(this.clock.now()).toISOString(), level, msg })
    }
    const text = this.o.redact(line) + '\n'
    try {
      if (this.size + text.length > this.maxBytes) this.rotate()
      appendFileSync(this.o.file, text)
      this.size += text.length
    } catch {
      // Logging must never take the app down.
    }
  }

  private rotate(): void {
    rmSync(rotated(this.o.file, this.keep - 1), { force: true })
    for (let n = this.keep - 2; n >= 1; n--) if (existsSync(rotated(this.o.file, n))) renameSync(rotated(this.o.file, n), rotated(this.o.file, n + 1))
    if (existsSync(this.o.file)) renameSync(this.o.file, rotated(this.o.file, 1))
    this.size = 0
  }
}
