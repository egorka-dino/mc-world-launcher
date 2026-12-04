import type { Logger, SystemInfo } from '../../src/core/ports'

export interface LogEntry { level: 'info' | 'warn' | 'error'; msg: string; data?: object | undefined }

export function spyLogger(): Logger & { entries: LogEntry[] } {
  const entries: LogEntry[] = []
  const mk = (level: LogEntry['level']) => (msg: string, data?: object) => void entries.push({ level, msg, data })
  return { entries, info: mk('info'), warn: mk('warn'), error: mk('error') }
}

export const system = (gb: number): SystemInfo => ({ platform: 'darwin', arch: 'arm64', totalMemoryMb: gb * 1024 })
