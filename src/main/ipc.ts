import { mkdir } from 'node:fs/promises'
import type { Playtime } from '@core/services/Playtime'
import type { ZodType } from 'zod'
import { LauncherError, toPublicError } from '@shared/errors'
import type { PublicError } from '@shared/errors'
import { INVOKE_CHANNELS, ipcPayloadSchemas } from '@shared/ipc'
import type { AppInfo, InvokeChannel, IpcPayload, IpcPayloadChannel, IpcResult } from '@shared/ipc'
import type { SettingsPatch } from '@shared/settings'
import type { ResourcePackChoice } from '@shared/resourcePacks'
import type { SeedWorld, SeedWorldLink } from '@shared/seedWorld'
import type { UpdateController } from '@shared/update'
import type { GameController, DiagnosticsService, JavaService, ServerService, SessionService, SettingsService, VersionService } from '@core/services/types'
import type { McWorldAccounts } from '@core/services/McWorldAccounts'
import type { WardrobeService } from '@core/services/WardrobeService'
import type { WardrobeKind } from '@shared/wardrobe'
import type { Container } from './container'
import type { FriendsService } from '@core/services/FriendsService'
import type { ExternalServers } from '@core/services/ExternalServers'
import type { JoinLinks } from '@core/services/JoinLinks'
import type { JoinLink } from '@shared/joinLinks'
import type { MissingMods } from '@core/services/MissingMods'
import type { HostedConfig } from '@shared/friends'
import type { AddonChange } from '@shared/addons'
import type { ConfigTarget } from '@shared/configs'
import type { PluginKind } from '@shared/plugins'
import type { CatalogTranslationRequest, ModChange, ModDetailsRequest, ModSearch } from '@shared/mods'
import type { Screenshots } from './screenshots'

/** What the handlers need from the host (native dialogs, opening folders): faked in tests, Electron in production. */
export interface PlatformApi {
  pickJava(): Promise<string | null>
  pickGameDir(): Promise<string | null>
  /** A plugin or a mod for an own server. */
  pickAddon(): Promise<string | null>
  openPath(path: string): Promise<void>
}

export interface IpcDeps {
  appInfo: AppInfo
  settings: SettingsService
  listResourcePacks(): Promise<ResourcePackChoice[]>
  mods: Container['mods']
  plugins: Container['plugins']
  configs: Container['configs']
  session: SessionService
  accounts?: McWorldAccounts | undefined
  wardrobe?: WardrobeService | undefined
  focusAfterLogin?(): void
  versions: VersionService
  java: JavaService
  servers: ServerService
  controller: GameController
  playtime: Pick<Playtime, 'intervals'>
  diagnostics: DiagnosticsService
  update: UpdateController
  platform: PlatformApi
  screenshots: Pick<Screenshots, 'list' | 'image' | 'copy' | 'shareTelegram' | 'reveal' | 'trash' | 'openFolder'>
  redact: (text: string) => string
  /** Remember a Java the player chose in the native dialog (the only way a custom Java becomes runnable). */
  approveJava: (path: string) => void
  takeSeedWorldLink(): SeedWorldLink | null
  takeJoinLink(): { link: JoinLink | null } | null
  joinLinks: Pick<JoinLinks, 'play'>
  friends: FriendsService
  external: ExternalServers
  missingMods: MissingMods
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
  // Once an update is being handed over the launcher is about to quit: no new install/launch may start under it.
  const notWhileUpdating = <T>(fn: () => T): T => {
    if (d.update.isApplying()) throw new LauncherError('CANCELLED')
    return fn()
  }
  const plain = (fn: () => Promise<unknown> | unknown): IpcHandler => () => call(fn)
  const accounts = () => {
    if (!d.accounts) throw new LauncherError('ACCOUNT_STORAGE_FAILED')
    return d.accounts
  }
  const wardrobe = () => {
    if (!d.wardrobe) throw new LauncherError('ACCOUNT_STORAGE_FAILED')
    return d.wardrobe
  }
  const ensureAccountEditable = () => notWhileUpdating(() => {
    if (d.servers.state().join?.kind === 'waking' ||
      ['installing', 'launching', 'running', 'stopping'].includes(d.controller.state().kind)) {
      throw new LauncherError('ALREADY_RUNNING')
    }
  })

  const handlers: IpcHandlers = {
    'app:info': plain(() => d.appInfo),
    'settings:get': plain(() => d.settings.get()),
    'settings:resourcePacks': plain(() => d.listResourcePacks()),
    'settings:update': guarded('settings:update', (patch: SettingsPatch) => {
      // Settings that decide what is installed or launched cannot change underneath a running install or game.
      const state = d.controller.state()
      const busy = d.servers.state().join?.kind === 'waking' ||
        ['installing', 'launching', 'running', 'stopping'].includes(state.kind) ||
        (state.kind === 'checking' && state.thenPlay)
      const locked = (['gameDir', 'java', 'selectedVersion'] as const).find((k) => patch[k] !== undefined)
      if (busy && locked) throw new LauncherError('SETTINGS_INVALID', { params: { field: locked, reason: 'busy' } })
      return d.settings.update(patch)
    }),
    'session:get': plain(() => d.session.get()),
    'session:setNickname': guarded('session:setNickname', (p: { nickname: string }) => d.session.setNickname(p.nickname)),
    'session:selectAccount': guarded('session:selectAccount', (p: { id: string | null }) => {
      ensureAccountEditable()
      accounts().select(p.id)
    }),
    'session:signIn': guarded('session:signIn', async (p: { id: string | null }) => {
      ensureAccountEditable()
      await accounts().signIn(p.id, ensureAccountEditable)
      d.focusAfterLogin?.()
    }),
    'session:cancelSignIn': plain(() => accounts().cancelSignIn()),
    'session:signOut': guarded('session:signOut', (p: { id: string }) => {
      ensureAccountEditable()
      return accounts().signOut(p.id)
    }),
    'session:recheck': plain(async () => {
      const active = accounts().selected
      if (active) await accounts().recheck(active)
      return d.session.get()
    }),
    'session:openProfile': plain(() => accounts().openProfile()),
    'versions:list': guarded('versions:list', async (p: { includeUnverified: boolean }) => {
      const list = await d.versions.list(p)
      const state = d.controller.state()
      const selected = d.settings.get().selectedVersion
      // The controller knows the real install status of the selected version; other versions stay `unknown`.
      return { ...list, items: list.items.map((i) => (i.id === selected && state.kind === 'idle' && !state.seedWorld && !state.serverVersion ? { ...i, install: state.install } : i)) }
    }),
    'playtime:intervals': guarded('playtime:intervals', (range: IpcPayload<'playtime:intervals'>) => d.playtime.intervals(range)),
    'game:state': plain(() => d.controller.state()),
    'mods:search': guarded('mods:search', (p: ModSearch) => d.mods.search(p)),
    'mods:details': guarded('mods:details', (p: ModDetailsRequest) => d.mods.details(p)),
    'mods:translations': guarded('mods:translations', (p: CatalogTranslationRequest) => d.mods.translations(p)),
    'mods:list': guarded('mods:list', (p: { version: string }) => d.mods.list(p.version)),
    'mods:change': guarded('mods:change', (p: ModChange) => notWhileUpdating(() => d.mods.change(p))),
    'mods:skipped': guarded('mods:skipped', (p: { version: string }) => d.mods.skipped(p.version)),
    'mods:turnOn': guarded('mods:turnOn', (p: { version: string; key: string }) => d.mods.turnOn(p.version, p.key)),
    'mods:turnOffBroken': plain(() => notWhileUpdating(() => d.mods.turnOffBroken())),
    'mods:restorePrevious': plain(() => notWhileUpdating(() => d.mods.restorePrevious())),
    'mods:moveOffer': guarded('mods:moveOffer', (p: { version: string }) => d.mods.moveOffer(p.version)),
    'mods:movePlan': guarded('mods:movePlan', (p: { version: string; from?: string }) => d.mods.movePlan(p.version, p.from)),
    'mods:move': guarded('mods:move', (p: { version: string; from?: string }) => notWhileUpdating(() => d.mods.move(p.version, p.from))),
    'mods:stopMove': plain(() => d.mods.stopMove()),
    'mods:hideMove': guarded('mods:hideMove', (p: { version: string }) => d.mods.hideMove(p.version)),
    'plugins:list': guarded('plugins:list', (p: { kind: PluginKind; version: string }) => d.plugins.list(p)),
    'configs:list': guarded('configs:list', (p: { target: ConfigTarget }) => d.configs.list(p.target)),
    'configs:read': guarded('configs:read', (p: { target: ConfigTarget; path: string }) => d.configs.read(p.target, p.path)),
    'configs:save': guarded('configs:save', (p: { target: ConfigTarget; path: string; revision: string; text: string; force: boolean }) =>
      notWhileUpdating(() => d.configs.save(p.target, p.path, p.revision, p.text, p.force))),
    'configs:restore': guarded('configs:restore', (p: { target: ConfigTarget; path: string; revision: string }) => notWhileUpdating(() => d.configs.restore(p.target, p.path, p.revision))),
    'game:primary': plain(() => notWhileUpdating(() => d.controller.primary())),
    'game:install': plain(() => notWhileUpdating(() => d.controller.install())),
    'game:cancel': plain(() => d.controller.cancel()),
    'game:stop': plain(() => d.controller.stop()),
    'game:retry': plain(() => notWhileUpdating(() => d.controller.retry())),
    'game:refresh': plain(() => d.controller.refresh()),
    'game:playServer': guarded('game:playServer', (p: { serverId: string }) => notWhileUpdating(() => d.controller.playOnServer(p.serverId))),
    'world:takeLink': plain(d.takeSeedWorldLink),
    'world:play': guarded('world:play', (world: SeedWorld) => notWhileUpdating(() => d.controller.playSeedWorld(world))),
    'join:takeLink': plain(d.takeJoinLink),
    'join:play': guarded('join:play', (link: JoinLink) => notWhileUpdating(() => d.joinLinks.play(link))),
    'servers:state': plain(() => d.servers.state()),
    'servers:refresh': plain(() => d.servers.refresh()),
    'servers:refreshStatuses': plain(() => d.servers.refreshStatuses()),
    'servers:players': guarded('servers:players', (p: { id: string }) =>
      accounts().players(p.id, d.servers.state().servers.filter((server) => server.status === 'online').map((server) => server.id))),
    'servers:cancelWake': plain(() => d.controller.cancelWake()),
    'wardrobe:list': guarded('wardrobe:list', (p: { accountId: string; kind: WardrobeKind; cursor: string | null }) =>
      wardrobe().list(p.accountId, p.kind, p.cursor)),
    'wardrobe:texture': guarded('wardrobe:texture', (p: { accountId: string; kind: WardrobeKind; id: string; revision: number }) =>
      wardrobe().texture(p.accountId, p.kind, p.id, p.revision)),
    'wardrobe:select': guarded('wardrobe:select', (p: { accountId: string; kind: WardrobeKind; id: string | null; previousId: string | null }) =>
      wardrobe().select(p.accountId, p.kind, p.id, p.previousId)),
    'java:detect': plain(() => d.java.detect()),
    'java:validate': guarded('java:validate', (p: { path: string }) => d.java.validateCustom(p.path)),
    'dialog:pickJava': plain(async () => {
      const picked = await d.platform.pickJava()
      if (picked) d.approveJava(picked) // only a path that came out of the native dialog is ever approved
      return picked
    }),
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
    'screenshots:list': plain(() => d.screenshots.list()),
    'screenshots:image': guarded('screenshots:image', ({ id, size }: IpcPayload<'screenshots:image'>) => d.screenshots.image(id, size)),
    'screenshots:copy': guarded('screenshots:copy', ({ id }: IpcPayload<'screenshots:copy'>) => d.screenshots.copy(id)),
    'screenshots:shareTelegram': guarded('screenshots:shareTelegram', ({ id }: IpcPayload<'screenshots:shareTelegram'>) => d.screenshots.shareTelegram(id)),
    'screenshots:reveal': guarded('screenshots:reveal', ({ id }: IpcPayload<'screenshots:reveal'>) => d.screenshots.reveal(id)),
    'screenshots:trash': guarded('screenshots:trash', ({ id }: IpcPayload<'screenshots:trash'>) => d.screenshots.trash(id)),
    'screenshots:openFolder': plain(() => d.screenshots.openFolder()),
    'diag:collect': plain(() => d.diagnostics.collect(d.controller.state())),
    'update:state': plain(() => d.update.state()),
    'update:check': plain(() => d.update.check()),
    'update:apply': plain(() => d.update.apply()),
    'update:whatsNew': plain(() => d.update.whatsNew()),
    'update:dismissWhatsNew': plain(() => d.update.dismissWhatsNew()),
    'friends:state': plain(() => d.friends.state()),
    'friends:create': guarded('friends:create', (p: { name: string; config: HostedConfig }) => notWhileUpdating(() => d.friends.createServer(p.name, p.config))),
    'friends:update': guarded('friends:update', (p: { id: string; config: HostedConfig }) => d.friends.updateServer(p.id, p.config)),
    'friends:start': guarded('friends:start', (p: { id: string }) => notWhileUpdating(() => d.friends.startServer(p.id))),
    'friends:stop': guarded('friends:stop', (p: { id: string }) => d.friends.stopServer(p.id)),
    'friends:delete': guarded('friends:delete', (p: { id: string }) => d.friends.deleteServer(p.id)),
    'friends:site': guarded('friends:site', (p: { id: string; on: boolean }) => d.friends.setSite(p.id, p.on)),
    'friends:operator': guarded('friends:operator', (p: { id: string; nickname: string; on: boolean }) => d.friends.setOperator(p.id, p.nickname, p.on)),
    'friends:restart': guarded('friends:restart', (p: { id: string }) => notWhileUpdating(() => d.friends.restartServer(p.id))),
    'friends:addons': guarded('friends:addons', (p: { id: string }) => d.friends.addons(p.id)),
    'friends:addonChange': guarded('friends:addonChange', (p: { id: string; change: AddonChange }) => notWhileUpdating(() => d.friends.changeAddon(p.id, p.change))),
    'friends:addonFile': guarded('friends:addonFile', async (p: { id: string }) => {
      const picked = await d.platform.pickAddon()
      return picked === null ? null : notWhileUpdating(() => d.friends.addAddon(p.id, picked))
    }),
    'friends:addonFileAnyway': guarded('friends:addonFileAnyway', (p: { id: string }) => notWhileUpdating(() => d.friends.addAskedAddon(p.id))),
    'friends:addonUpdates': guarded('friends:addonUpdates', (p: { id: string }) => d.friends.addonUpdates(p.id)),
    'friends:renewAddons': guarded('friends:renewAddons', (p: { id: string }) => notWhileUpdating(() => d.friends.renewAddons(p.id))),
    'friends:restoreCopy': guarded('friends:restoreCopy', (p: { id: string }) => notWhileUpdating(() => d.friends.restoreCopy(p.id))),
    'friends:playOwn': guarded('friends:playOwn', (p: { id: string }) => notWhileUpdating(() => d.friends.playOwn(p.id))),
    'friends:serverLog': guarded('friends:serverLog', (p: { id: string }) => d.friends.serverLog(p.id)),
    'friends:openServerDir': guarded('friends:openServerDir', async (p: { id: string }) => {
      const dir = d.friends.serverDir(p.id)
      if (!dir) throw new LauncherError('INVALID_INPUT')
      await mkdir(dir, { recursive: true })
      await d.platform.openPath(dir)
    }),
    'friends:add': guarded('friends:add', (p: { code: string }) => d.friends.addFriend(p.code)),
    'friends:forget': guarded('friends:forget', (p: { code: string }) => d.friends.removeFriend(p.code)),
    'friends:refresh': plain(() => d.friends.refresh()),
    'friends:connect': guarded('friends:connect', (p: { code: string }) => d.friends.connect(p.code)),
    'friends:play': guarded('friends:play', (p: { code: string; without: string[] }) => notWhileUpdating(() => d.friends.playFriend(p.code, p.without))),
    'friends:disconnect': guarded('friends:disconnect', (p: { code: string }) => d.friends.disconnect(p.code)),
    'external:state': plain(() => d.external.state()),
    'external:refresh': guarded('external:refresh', (p: { force: boolean }) => d.external.refresh(p.force)),
    'external:add': guarded('external:add', (p: { address: string }) => d.external.add(p.address)),
    'external:update': guarded('external:update', (p: { address: string; name: string; version: string | null }) => d.external.update(p.address, p.name, p.version)),
    'external:remove': guarded('external:remove', (p: { address: string }) => d.external.remove(p.address)),
    'external:play': guarded('external:play', (p: { address: string }) => notWhileUpdating(() => d.external.play(p.address))),
    'missing:state': plain(() => d.missingMods.state()),
    'missing:install': plain(() => notWhileUpdating(() => d.missingMods.install())),
    'missing:dismiss': plain(() => d.missingMods.dismiss()),
    'diag:recentLog': guarded('diag:recentLog', (p: { lines: number; source?: 'game' | 'launcher' }) => d.diagnostics.recentLog(p.source ?? 'game', p.lines)),
  }
  // Compile-time/ runtime guard: every channel in the contract has a handler.
  for (const c of INVOKE_CHANNELS) if (!handlers[c]) throw new LauncherError('UNKNOWN', { details: `missing handler for ${c}` })
  return handlers
}

export interface TrustedRenderer {
  /** Development server URL; only ever set when the app is not packaged. */
  devUrl?: string | undefined
  /** `file://` URL of the packaged renderer page. */
  fileUrl: string
}

/**
 * Only the app's own page may invoke handlers: in development the exact origin of the dev server, when packaged exactly the
 * renderer's file URL (query and hash ignored). No prefix or suffix matching.
 */
export function isTrustedSender(url: string, trusted: TrustedRenderer): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (trusted.devUrl) {
    try {
      return parsed.origin !== 'null' && parsed.origin === new URL(trusted.devUrl).origin
    } catch {
      return false
    }
  }
  if (parsed.protocol !== 'file:') return false
  const expected = new URL(trusted.fileUrl)
  return parsed.pathname === expected.pathname && parsed.host === expected.host
}
