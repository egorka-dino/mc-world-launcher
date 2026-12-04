import { join } from 'node:path'
import Conf from 'conf'
import type { KeyValueStore, Logger } from '@core/ports'
import { quarantineIfCorrupt } from './quarantine'

export interface ConfStoreOptions {
  /** Directory that holds `<name>.json`. */
  cwd: string
  name?: string
  logger?: Logger
  now?: () => number
}

/** KeyValueStore over `conf` (the library electron-store is built on) without an Electron runtime: used in tests. */
export function createConfStore({ cwd, name = 'config', logger, now }: ConfStoreOptions): KeyValueStore {
  const quarantined = quarantineIfCorrupt(join(cwd, `${name}.json`), now)
  if (quarantined) logger?.warn('config file was not valid JSON; kept a backup and started fresh', { backup: quarantined })
  const conf = new Conf<Record<string, unknown>>({ cwd, configName: name })
  return {
    get: <T>(key: string) => conf.get(key) as T | undefined,
    set: <T>(key: string, value: T) => conf.set(key, value),
  }
}
