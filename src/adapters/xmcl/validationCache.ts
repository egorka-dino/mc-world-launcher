import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Remembers when an installation was last fully verified by SHA-1, so later checks only re-hash files modified since. */
export interface ValidationCache {
  get(key: string): number | undefined
  set(key: string, validatedAt: number): void
  delete(key: string): void
}

export class MemoryValidationCache implements ValidationCache {
  private readonly m = new Map<string, number>()
  get(key: string): number | undefined {
    return this.m.get(key)
  }
  set(key: string, v: number): void {
    this.m.set(key, v)
  }
  delete(key: string): void {
    this.m.delete(key)
  }
}

/** `cache/validated.json`: `{ "<gameDir>|<version>": epochMs }`, written atomically; unreadable files are treated as empty. */
export class FileValidationCache implements ValidationCache {
  private data: Record<string, number>

  constructor(private readonly file: string) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      this.data = Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === 'number')) as Record<string, number>
    } catch {
      this.data = {}
    }
  }
  get(key: string): number | undefined {
    return this.data[key]
  }
  set(key: string, v: number): void {
    this.data[key] = v
    this.flush()
  }
  delete(key: string): void {
    delete this.data[key]
    this.flush()
  }
  private flush(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(this.data))
      renameSync(tmp, this.file)
    } catch {
      // A cache that cannot be written only costs a slower next check.
    }
  }
}
