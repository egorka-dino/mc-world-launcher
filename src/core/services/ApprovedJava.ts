import { resolve } from 'node:path'
import type { KeyValueStore } from '../ports'

const KEY = 'approvedJava'
const MAX = 20

/**
 * Custom Java executables the player chose in the native file dialog. The renderer can ask the main process to run
 * a Java only if its path is on this list, so a compromised renderer cannot make main execute an arbitrary file
 * (review finding 1). Persisted, so a choice survives restarts; the main process is the only writer.
 */
export class ApprovedJava {
  constructor(private readonly store: KeyValueStore) {}

  private list(): string[] {
    const raw = this.store.get<unknown>(KEY)
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  }

  approve(path: string): void {
    const p = resolve(path)
    this.store.set(KEY, [...this.list().filter((x) => x !== p), p].slice(-MAX))
  }

  isApproved(path: string): boolean {
    return this.list().includes(resolve(path))
  }
}
