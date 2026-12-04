import type { KeyValueStore } from '@core/ports'

/** In-memory KeyValueStore for unit tests and the fake bridge. Values are cloned so callers cannot mutate stored state. */
export class MemoryStore implements KeyValueStore {
  private readonly data = new Map<string, string>()
  get<T>(key: string): T | undefined {
    const raw = this.data.get(key)
    return raw === undefined ? undefined : (JSON.parse(raw) as T)
  }
  set<T>(key: string, value: T): void {
    this.data.set(key, JSON.stringify(value))
  }
}
