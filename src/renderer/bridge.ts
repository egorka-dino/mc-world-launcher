import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { publicError } from '@shared/errors'

export const preview = import.meta.env.DEV && import.meta.env.MODE === 'ui'

export function launcherBridge(): LauncherBridge {
  return window.launcher
}

/** IPC handlers return public errors. Transport failures still need a user-facing error. */
export async function invoke<T>(operation: () => Promise<IpcResult<T>>): Promise<IpcResult<T>> {
  try {
    return await operation()
  } catch {
    return { ok: false, error: publicError('UNKNOWN') }
  }
}
