import type { SpawnOptions } from 'node:child_process'

export function windowsObserverCommand(script: string, values: readonly (string | number)[], options: SpawnOptions): [string[], SpawnOptions]
