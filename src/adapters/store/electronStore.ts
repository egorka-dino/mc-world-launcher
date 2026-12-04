import { join } from 'node:path'
import { app } from 'electron'
import Store from 'electron-store'
import type { KeyValueStore, Logger } from '@core/ports'
import { quarantineIfCorrupt } from './quarantine'

/** Production KeyValueStore: `<userData>/config.json` via electron-store (ARCHITECTURE §7). Call after `app.setName`. */
export function createElectronStore(logger?: Logger): KeyValueStore {
  const quarantined = quarantineIfCorrupt(join(app.getPath('userData'), 'config.json'))
  if (quarantined) logger?.warn('config file was not valid JSON; kept a backup and started fresh', { backup: quarantined })
  const store = new Store<Record<string, unknown>>({ name: 'config' })
  return {
    get: <T>(key: string) => store.get(key) as T | undefined,
    set: <T>(key: string, value: T) => store.set(key, value),
  }
}
