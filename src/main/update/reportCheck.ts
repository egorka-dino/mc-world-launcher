import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { KeyValueStore } from '@core/ports'

const REPORT_URL = 'https://mc-world.egorka.fun/api/launcher/update-check'
const REPORT_TIMEOUT_MS = 2_000
const INSTALL_ID_KEY = 'launcherInstallId'
const installIdSchema = z.uuidv4()
const platforms: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macos', win32: 'windows', linux: 'linux' }

function installationId(store: KeyValueStore): string {
  // The main process owns the store under Electron's single-instance lock. Keep the read and write synchronous.
  const saved = installIdSchema.safeParse(store.get<unknown>(INSTALL_ID_KEY))
  if (saved.success) return saved.data
  const id = randomUUID()
  store.set(INSTALL_ID_KEY, id)
  return id
}

export async function reportUpdateCheck(
  store: KeyValueStore,
  os: NodeJS.Platform,
  version: string,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<void> {
  const platform = platforms[os]
  if (!platform || signal.aborted) return
  const response = await send(REPORT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ installId: installationId(store), version, platform }),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(REPORT_TIMEOUT_MS)]),
  })
  // A successful response is 204. Discard any body, including error pages.
  await response.body?.cancel()
}
