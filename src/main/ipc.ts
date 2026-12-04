import { mkdir } from 'node:fs/promises'
import type { ZodType } from 'zod'
import { LauncherError, toPublicError } from '@shared/errors'
import type { PublicError } from '@shared/errors'
import { INVOKE_CHANNELS, ipcPayloadSchemas } from '@shared/ipc'
import type { AppInfo, InvokeChannel, IpcPayloadChannel, IpcResult } from '@shared/ipc'
import type { GameController, DiagnosticsService, JavaService, SessionService, SettingsService, VersionService } from '@core/services/types'

/** What the handlers need from the host (native dialogs, opening folders): faked in tests, Electron in production. */
export interface PlatformApi {
  pickJava(): Promise<string | null>
  pickGameDir(): Promise<string | null>
  openPath(path: string): Promise<void>
}

export interface IpcDeps {
  appInfo: AppInfo
  settings: SettingsService
  session: SessionService
  versions: VersionService
  java: JavaService
  controller: GameController
  diagnostics: DiagnosticsService
  platform: PlatformApi
  redact: (text: string) => string
}

export type IpcHandler = (payload: unknown) => Promise<IpcResult<unknown>>
export type IpcHandlers = Record<InvokeChannel, IpcHandler>

const ok = <T>(value: T): IpcResult<T> => ({ ok: true, value })

function invalid(channel: string, error: unknown, redact: (s: string) => string): IpcResult<never> {
  const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] }).issues ?? []
  const first = issues[0]
  const field = first ? first.path.map(String).join('.') || channel : channel
  const code = channel === 'settings:update' ? 'SETTINGS_INVALID' : 'INVALID_INPUT'
  const err: PublicError = {
    code,
    message: code === 'SETTINGS_INVALID' ? 'The settings are invalid' : 'Invalid request',
    details: redact(`${channel}: ${field}: ${first?.message ?? 'invalid payload'}`),
    ...(code === 'SETTINGS_INVALID' ? { params: { field, reason: first?.message ?? 'invalid' } } : {}),
  }
  return { ok: false, error: err }
}

/**
 * One plain async function per invoke channel: validate the payload with the shared Zod schema, call the service or
 * controller, and answer `{ ok, value | error }`. Services are never reached with invalid input and nothing is thrown across IPC.
 */
export function createIpcHandlers(d: IpcDeps): IpcHandlers {
  const guarded =
    <C extends IpcPayloadChannel>(channel: C, run: (payload: never) => Promise<unknown> | unknown): IpcHandler =>
    async (raw) => {
      const parsed = (ipcPayloadSchemas[channel] as ZodType).safeParse(raw)
      if (!parsed.success) return invalid(channel, parsed.error, d.redact)
      return call(() => run(parsed.data as never))
    }
  const call = async (fn: () => Promise<unknown> | unknown): Promise<IpcResult<unknown>> => {
    try {
      return ok(await fn())
    } catch (e) {
      return { ok: false, error: toPublicError(e, undefined, d.redact) }
    }
  }
  const plain = (fn: () => Promise<unknown> | unknown): IpcHandler => () => call(fn)

  const handlers: IpcHandlers = {
    'app:info': plain(() => d.appInfo),
    'settings:get': plain(() => d.settings.get()),
    'settings:update': guarded('settings:update', (patch) => d.settings.update(patch)),
    'session:get': plain(() => d.session.get()),
    'session:setNickname': guarded('session:setNickname', (p: { nickname: string }) => d.session.setNickname(p.nickname)),
    'versions:list': guarded('versions:list', async (p: { includeUnverified: boolean }) => {
      const list = await d.versions.list(p)
      const state = d.controller.state()
      const selected = d.settings.get().selectedVersion
      // The controller knows the real install status of the selected version; other versions stay `unknown`.
      return { ...list, items: list.items.map((i) => (i.id === selected && state.kind === 'idle' ? { ...i, install: state.install } : i)) }
    }),
    'game:state': plain(() => d.controller.state()),
    'game:primary': plain(() => d.controller.primary()),
    'game:install': plain(() => d.controller.install()),
    'game:cancel': plain(() => d.controller.cancel()),
    'game:stop': plain(() => d.controller.stop()),
    'game:retry': plain(() => d.controller.retry()),
    'game:refresh': plain(() => d.controller.refresh()),
    'java:detect': plain(() => d.java.detect()),
    'java:validate': guarded('java:validate', (p: { path: string }) => d.java.validateCustom(p.path)),
    'dialog:pickJava': plain(() => d.platform.pickJava()),
    'dialog:pickGameDir': plain(() => d.platform.pickGameDir()),
    'shell:openGameDir': plain(async () => {
      const dir = d.settings.get().gameDir
      await mkdir(dir, { recursive: true })
      await d.platform.openPath(dir)
    }),
    'shell:openLogsDir': plain(async () => {
      const dir = d.diagnostics.paths().logsDir
      await mkdir(dir, { recursive: true })
      await d.platform.openPath(dir)
    }),
    'diag:collect': plain(() => d.diagnostics.collect(d.controller.state())),
    'diag:recentLog': guarded('diag:recentLog', (p: { lines: number; source?: 'game' | 'launcher' }) => d.diagnostics.recentLog(p.source ?? 'game', p.lines)),
  }
  // Compile-time/ runtime guard: every channel in the contract has a handler.
  for (const c of INVOKE_CHANNELS) if (!handlers[c]) throw new LauncherError('UNKNOWN', { details: `missing handler for ${c}` })
  return handlers
}

/** Only pages of this app may invoke handlers: the dev server URL or the packaged `file://` renderer. */
export function isTrustedSender(url: string, rendererDevUrl: string | undefined): boolean {
  if (rendererDevUrl && url.startsWith(rendererDevUrl)) return true
  return url.startsWith('file://') && /\/renderer\/index\.html(?:[?#].*)?$/.test(url)
}
