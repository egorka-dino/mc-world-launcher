import { z } from 'zod'
import { playtimeRangeSchema } from './playtime'
import type { PlaytimeInterval, TimeRange } from './playtime'
import type { PublicError } from './errors'
import type { Screenshot, ScreenshotSize, TelegramShareResult } from './screenshots'
import type { JavaProbe } from './java'
import type { GameState } from './lifecycle'
import { catalogTranslationSchema, modChangeSchema, modDetailsSchema, modListSchema, modMoveSchema, modSearchSchema, skippedOnSchema } from './mods'
import type { CatalogDetails, CatalogTranslation, CatalogTranslationRequest, ModChange, ModDetailsRequest, ModList, ModMove, ModMoveOffer, ModPage, ModSearch, SkippedMod } from './mods'
import type { ServerListState } from './servers'
import { PLAYER_RE } from './linkActions'
import { addonChangeSchema } from './addons'
import type { AddonChange, AddonFileResult, AddonUpdateResult, AddonUpdates, ServerAddon } from './addons'
import { configListSchema, configReadSchema, configRestoreSchema, configSaveSchema } from './configs'
import type { ConfigDocument, ConfigEntry, ConfigTarget } from './configs'
import { pluginListSchema } from './plugins'
import type { McWorldPlugin, PluginKind } from './plugins'
import { createServerSchema, hostedConfigSchema } from './friends'
import type { FriendsState, HostedConfig } from './friends'
import { externalAddSchema, externalRefreshSchema, externalTargetSchema, externalUpdateSchema } from './externalServers'
import type { ExternalServersState } from './externalServers'
import { MAX_FRIEND_MODS } from './friendMods'
import type { MissingModsState } from './friendMods'
import { externalJoin, worldJoin } from './joinLinks'
import type { JoinLink } from './joinLinks'
import type { SessionSummary } from './session'
import { seedWorldSchema } from './seedWorld'
import type { SeedWorld, SeedWorldLink } from './seedWorld'
import type { Settings, SettingsPatch } from './settings'
import type { ResourcePackChoice } from './resourcePacks'
import type { UpdateState, WhatsNew } from './update'
import { absolutePathSchema, settingsPatchSchema, usernameSchema } from './settings'
import type { VersionList } from './versions'
import type { WardrobeKind, WardrobePage, WardrobeSelection, WardrobeTexture } from './wardrobe'
import {
  wardrobeListPayloadSchema, wardrobeSelectPayloadSchema, wardrobeTexturePayloadSchema,
} from './wardrobe'

/** Every reply from main: never a raw throw across IPC (ARCHITECTURE §5.3). */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: PublicError }
export type Unsubscribe = () => void

export interface AppInfo {
  version: string
  platform: 'darwin' | 'win32' | 'linux'
  arch: 'arm64' | 'x64'
  totalMemoryMb: number
}

/** Invoke channels (renderer → main). */
export const INVOKE_CHANNELS = [
  'app:info',
  'settings:get',
  'settings:update',
  'settings:resourcePacks',
  'session:get',
  'session:setNickname',
  'session:selectAccount',
  'session:signIn',
  'session:cancelSignIn',
  'session:signOut',
  'session:recheck',
  'session:openProfile',
  'versions:list',
  'mods:search',
  'mods:details',
  'mods:translations',
  'mods:list',
  'mods:change',
  'mods:skipped',
  'mods:turnOn',
  'mods:turnOffBroken',
  'mods:restorePrevious',
  'mods:moveOffer',
  'mods:movePlan',
  'mods:move',
  'mods:stopMove',
  'mods:hideMove',
  'plugins:list',
  'configs:list',
  'configs:read',
  'configs:save',
  'configs:restore',
  'playtime:intervals',
  'game:state',
  'game:primary',
  'game:install',
  'game:cancel',
  'game:stop',
  'game:retry',
  'game:refresh',
  'game:playServer',
  'world:takeLink',
  'world:play',
  'join:takeLink',
  'join:play',
  'servers:state',
  'servers:refresh',
  'servers:refreshStatuses',
  'servers:players',
  'servers:cancelWake',
  'wardrobe:list',
  'wardrobe:texture',
  'wardrobe:select',
  'java:detect',
  'java:validate',
  'dialog:pickJava',
  'dialog:pickGameDir',
  'shell:openGameDir',
  'shell:openLogsDir',
  'screenshots:list',
  'screenshots:image',
  'screenshots:copy',
  'screenshots:shareTelegram',
  'screenshots:reveal',
  'screenshots:trash',
  'screenshots:openFolder',
  'diag:collect',
  'diag:recentLog',
  'update:state',
  'update:check',
  'update:apply',
  'update:whatsNew',
  'update:dismissWhatsNew',
  'friends:state',
  'friends:create',
  'friends:update',
  'friends:start',
  'friends:stop',
  'friends:delete',
  'friends:site',
  'friends:operator',
  'friends:restart',
  'friends:addons',
  'friends:addonChange',
  'friends:addonFile',
  'friends:addonFileAnyway',
  'friends:addonUpdates',
  'friends:renewAddons',
  'friends:restoreCopy',
  'friends:playOwn',
  'friends:serverLog',
  'friends:openServerDir',
  'friends:add',
  'friends:forget',
  'friends:refresh',
  'friends:connect',
  'friends:play',
  'friends:disconnect',
  'external:state',
  'external:refresh',
  'external:add',
  'external:update',
  'external:remove',
  'external:play',
  'missing:state',
  'missing:install',
  'missing:dismiss',
] as const
export type InvokeChannel = (typeof INVOKE_CHANNELS)[number]

/** Push channels (main → renderer). */
export const PUSH_CHANNELS = ['app:resume', 'game:state', 'game:log', 'session:changed', 'update:state', 'servers:state', 'world:link', 'join:link', 'friends:state', 'friends:open', 'external:state', 'missing:state'] as const
export type PushChannel = (typeof PUSH_CHANNELS)[number]

export const MAX_LOG_LINES = 2000

/** A server this launcher created: the id is only looked up in its own list. */
const ownServerPayload = z.object({ id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/) }).strict()
const friendCodePayload = z.object({ code: z.string().regex(/^[2-9A-HJKMNP-Z]{8}$/) }).strict()
const screenshotPayload = z.object({ id: z.uuid() }).strict()

const joinLinkSchema = z.discriminatedUnion('kind', [
  friendCodePayload.extend({ kind: z.literal('friend') }).strict(),
  z.object({ kind: z.literal('world'), id: z.string().refine((id) => worldJoin(id) !== null) }).strict(),
  externalTargetSchema.extend({ kind: z.literal('external') }).strict().refine(({ address }) => externalJoin(address) !== null),
])

/** Payload schemas, strict (unknown keys rejected). Channels not listed here take no payload. */
export const ipcPayloadSchemas = {
  'settings:update': settingsPatchSchema,
  'session:setNickname': z.object({ nickname: usernameSchema }).strict(),
  'session:selectAccount': z.object({ id: z.uuid().nullable() }).strict(),
  'session:signIn': z.object({ id: z.uuid().nullable() }).strict(),
  'session:signOut': z.object({ id: z.uuid() }).strict(),
  'servers:players': z.object({ id: z.uuid() }).strict(),
  'versions:list': z.object({ includeUnverified: z.boolean() }).strict(),
  'mods:search': modSearchSchema,
  'mods:details': modDetailsSchema,
  'mods:translations': catalogTranslationSchema,
  'mods:list': modListSchema,
  'mods:change': modChangeSchema,
  'mods:skipped': modListSchema,
  'mods:turnOn': skippedOnSchema,
  'mods:moveOffer': modListSchema,
  'mods:movePlan': modMoveSchema,
  'mods:move': modMoveSchema,
  'mods:hideMove': modListSchema,
  'plugins:list': pluginListSchema,
  'configs:list': configListSchema,
  'configs:read': configReadSchema,
  'configs:save': configSaveSchema,
  'configs:restore': configRestoreSchema,
  'playtime:intervals': playtimeRangeSchema,
  'game:playServer': z.object({ serverId: z.string().min(1).max(128) }).strict(),
  'world:play': seedWorldSchema,
  'join:play': joinLinkSchema,
  'wardrobe:list': wardrobeListPayloadSchema,
  'wardrobe:texture': wardrobeTexturePayloadSchema,
  'wardrobe:select': wardrobeSelectPayloadSchema,
  'screenshots:image': screenshotPayload.extend({ size: z.enum(['thumbnail', 'full']) }),
  'screenshots:copy': screenshotPayload,
  'screenshots:shareTelegram': screenshotPayload,
  'screenshots:reveal': screenshotPayload,
  'screenshots:trash': screenshotPayload,
  'java:validate': z.object({ path: absolutePathSchema }).strict(),
  'friends:create': createServerSchema,
  'friends:update': ownServerPayload.extend({ config: hostedConfigSchema }).strict(),
  'friends:start': ownServerPayload,
  'friends:stop': ownServerPayload,
  'friends:delete': ownServerPayload,
  'friends:site': ownServerPayload.extend({ on: z.boolean() }).strict(),
  'friends:operator': ownServerPayload.extend({ nickname: z.string().regex(PLAYER_RE), on: z.boolean() }).strict(),
  'friends:restart': ownServerPayload,
  'friends:addons': ownServerPayload,
  'friends:addonChange': ownServerPayload.extend({ change: addonChangeSchema }).strict(),
  // No path: the file comes out of the native dialog and nothing else.
  'friends:addonFile': ownServerPayload,
  'friends:addonFileAnyway': ownServerPayload,
  'friends:addonUpdates': ownServerPayload,
  'friends:renewAddons': ownServerPayload,
  'friends:restoreCopy': ownServerPayload,
  'friends:playOwn': ownServerPayload,
  'friends:serverLog': ownServerPayload,
  'friends:openServerDir': ownServerPayload,
  'friends:add': z.object({ code: z.string().min(1).max(300) }).strict(),
  'friends:forget': friendCodePayload,
  'friends:connect': friendCodePayload,
  'friends:play': friendCodePayload.extend({ without: z.array(z.string().min(1).max(64)).max(MAX_FRIEND_MODS) }).strict(),
  'friends:disconnect': friendCodePayload,
  'external:refresh': externalRefreshSchema,
  'external:add': externalAddSchema,
  'external:update': externalUpdateSchema,
  'external:remove': externalTargetSchema,
  'external:play': externalTargetSchema,
  'diag:recentLog': z
    .object({
      lines: z.int().min(1).max(MAX_LOG_LINES),
      source: z.enum(['game', 'launcher']).optional(),
    })
    .strict(),
} as const

export type IpcPayloadChannel = keyof typeof ipcPayloadSchemas
export type IpcPayload<C extends IpcPayloadChannel> = z.infer<(typeof ipcPayloadSchemas)[C]>

export interface RecentLogRequest {
  lines: number
  /** Which log: the running/last game (default) or the launcher itself. */
  source?: 'game' | 'launcher'
}

/**
 * The exact object the preload exposes as `window.launcher` (ARCHITECTURE §5.3, PLAN S02/S11).
 * It never exposes `ipcRenderer`. Event subscriptions return an unsubscribe function.
 */
export interface LauncherBridge {
  app: { info(): Promise<IpcResult<AppInfo>> }
  settings: {
    get(): Promise<IpcResult<Settings>>
    update(patch: SettingsPatch): Promise<IpcResult<Settings>>
    resourcePacks(): Promise<IpcResult<ResourcePackChoice[]>>
  }
  session: {
    get(): Promise<IpcResult<SessionSummary>>
    /** Validates `/^[A-Za-z0-9_]{3,16}$/`, persists, and returns the new offline session. */
    setNickname(nickname: string): Promise<IpcResult<SessionSummary>>
    selectAccount(id: string | null): Promise<IpcResult<void>>
    signIn(id: string | null): Promise<IpcResult<void>>
    cancelSignIn(): Promise<IpcResult<void>>
    signOut(id: string): Promise<IpcResult<void>>
    recheck(): Promise<IpcResult<SessionSummary>>
    openProfile(): Promise<IpcResult<void>>
  }
  versions: { list(opts: { includeUnverified: boolean }): Promise<IpcResult<VersionList>> }
  mods: {
    search(request: ModSearch): Promise<IpcResult<ModPage>>
    details(request: ModDetailsRequest): Promise<IpcResult<CatalogDetails>>
    translations(request: CatalogTranslationRequest): Promise<IpcResult<CatalogTranslation[]>>
    list(version: string): Promise<IpcResult<ModList>>
    change(request: ModChange): Promise<IpcResult<ModList>>
    /** The player's mods a game of this version starts without. */
    skipped(version: string): Promise<IpcResult<SkippedMod[]>>
    /** Takes back what `turnOffBroken` did to a file in `mods/`; the new list. */
    turnOn(version: string, key: string): Promise<IpcResult<SkippedMod[]>>
    /** After MOD_FAILED: turns the named mod off. The main process knows which one it is. */
    turnOffBroken(): Promise<IpcResult<void>>
    /** After UPDATE_FAILED: the mods get the versions they had before the latest update. */
    restorePrevious(): Promise<IpcResult<void>>
    /** Mods of another version of the game that are not on this one; null — there are none. */
    moveOffer(version: string): Promise<IpcResult<ModMoveOffer | null>>
    /** What a move would bring, asked now. Without `from` — from the best version. */
    movePlan(version: string, from?: string): Promise<IpcResult<ModMove>>
    /** Moves everything that can be moved, or nothing. The other version keeps its mods. */
    move(version: string, from?: string): Promise<IpcResult<ModMove>>
    /** `move` then ends with CANCELLED, and nothing has changed. */
    stopMove(): Promise<IpcResult<void>>
    /** The player does not want what is offered now. */
    hideMove(version: string): Promise<IpcResult<void>>
  }
  /** The MC World catalog; null — it is not for this player, and nothing says so. Installed through `mods.change` and `friends.addonChange`. */
  plugins: { list(kind: PluginKind, version: string): Promise<IpcResult<McWorldPlugin[] | null>> }
  /** Settings files of mods and plugins. The folder is chosen by the main process; a path is only a name inside `plugins/` or `config/`. */
  configs: {
    list(target: ConfigTarget): Promise<IpcResult<ConfigEntry[]>>
    read(target: ConfigTarget, path: string): Promise<IpcResult<ConfigDocument>>
    /** CONFIG_CHANGED when the file is not what `revision` says; CONFIG_BROKEN with the line, unless `force`. */
    save(target: ConfigTarget, path: string, revision: string, text: string, force: boolean): Promise<IpcResult<ConfigDocument>>
    /** The version before the last save and the one of now change places. */
    restore(target: ConfigTarget, path: string, revision: string): Promise<IpcResult<ConfigDocument>>
  }
  world: {
    takeLink(): Promise<IpcResult<SeedWorldLink | null>>
    play(world: SeedWorld): Promise<IpcResult<void>>
  }
  /** Links that start the game on one server. */
  join: {
    /** The link that was opened last; `link: null` — it cannot be used. Null — nothing new. */
    takeLink(): Promise<IpcResult<{ link: JoinLink | null } | null>>
    /** What Play of this server does. A server the player does not have yet is added to the list first. */
    play(link: JoinLink): Promise<IpcResult<void>>
  }
  playtime: { intervals(range: TimeRange): Promise<IpcResult<PlaytimeInterval[]>> }
  game: {
    state(): Promise<IpcResult<GameState>>
    /** "Установить и играть" / "Играть": install if needed, then launch. */
    primary(): Promise<IpcResult<void>>
    install(): Promise<IpcResult<void>>
    cancel(): Promise<IpcResult<void>>
    stop(): Promise<IpcResult<void>>
    retry(): Promise<IpcResult<void>>
    /** Re-run the install check (also dismisses an error banner). */
    refresh(): Promise<IpcResult<void>>
    /** "Играть на сервере": like `primary()`, and the game connects to this MC-World server as soon as it starts. */
    playServer(serverId: string): Promise<IpcResult<void>>
  }
  servers: {
    state(): Promise<IpcResult<ServerListState>>
    /** Fetch the list from the site now; resolves with the new state (failure is `failed: true`, not an error). */
    refresh(): Promise<IpcResult<ServerListState>>
    /** Live status and player count of every listed server; the new values arrive as `servers:state` pushes. */
    refreshStatuses(): Promise<IpcResult<void>>
    players(accountId: string): Promise<IpcResult<Record<string, string[]>>>
    cancelWake(): Promise<IpcResult<void>>
  }
  /**
   * The selected MC World account's skins and capes (ARCHITECTURE §17). Every call names the account it is for; main
   * answers CANCELLED when that account is no longer selected. Bearer tokens never leave main.
   */
  wardrobe: {
    list<K extends WardrobeKind>(accountId: string, kind: K, cursor: string | null): Promise<IpcResult<WardrobePage<K>>>
    texture(accountId: string, kind: WardrobeKind, id: string, revision: number): Promise<IpcResult<WardrobeTexture>>
    /** `previousId`: the active item the player saw; the site answers a conflict when it changed since. */
    select(accountId: string, kind: WardrobeKind, id: string | null, previousId: string | null): Promise<IpcResult<WardrobeSelection>>
  }
  java: {
    detect(): Promise<IpcResult<JavaProbe[]>>
    validate(path: string): Promise<IpcResult<JavaProbe>>
  }
  dialog: {
    pickJava(): Promise<IpcResult<string | null>>
    pickGameDir(): Promise<IpcResult<string | null>>
  }
  shell: {
    openGameDir(): Promise<IpcResult<void>>
    openLogsDir(): Promise<IpcResult<void>>
  }
  screenshots: {
    list(): Promise<IpcResult<Screenshot[]>>
    image(id: string, size: ScreenshotSize): Promise<IpcResult<string>>
    copy(id: string): Promise<IpcResult<void>>
    shareTelegram(id: string): Promise<IpcResult<TelegramShareResult>>
    reveal(id: string): Promise<IpcResult<void>>
    trash(id: string): Promise<IpcResult<void>>
    openFolder(): Promise<IpcResult<void>>
  }
  diag: {
    /** Redacted diagnostics report; the renderer copies it with `navigator.clipboard`. */
    collect(): Promise<IpcResult<string>>
    recentLog(req: RecentLogRequest): Promise<IpcResult<string[]>>
  }
  update: {
    state(): Promise<IpcResult<UpdateState>>
    /** Check for a new launcher version now. */
    check(): Promise<IpcResult<void>>
    /** Install the downloaded update and restart the launcher. */
    apply(): Promise<IpcResult<void>>
    whatsNew(): Promise<IpcResult<WhatsNew | null>>
    dismissWhatsNew(): Promise<IpcResult<void>>
  }
  /** Experimental servers for friends . */
  friends: {
    state(): Promise<IpcResult<FriendsState>>
    /** `acceptEula`: the player ticked the Minecraft EULA box in the create dialog. */
    create(name: string, config: HostedConfig, acceptEula: true): Promise<IpcResult<FriendsState>>
    update(id: string, config: HostedConfig): Promise<IpcResult<FriendsState>>
    /** One server runs at a time. */
    start(id: string): Promise<IpcResult<FriendsState>>
    stop(id: string): Promise<IpcResult<FriendsState>>
    /** Removes the server from the launcher and its room from the coordinator; the world folder stays on disk. */
    remove(id: string): Promise<IpcResult<FriendsState>>
    /** The player lets the signed-in account manage the server from the MC World site, or takes that back. */
    site(id: string, on: boolean): Promise<IpcResult<FriendsState>>
    /** Makes a player of the running server an operator, or takes that back. */
    operator(id: string, nickname: string, on: boolean): Promise<IpcResult<FriendsState>>
    restart(id: string): Promise<IpcResult<FriendsState>>
    /** The plugins or mods of the server, and what they are after a change. A working server learns about it at its next start. */
    addons(id: string): Promise<IpcResult<ServerAddon[]>>
    addonChange(id: string, change: AddonChange): Promise<IpcResult<ServerAddon[]>>
    /** Asks for a JAR on this computer; null — nothing was chosen. One for another Minecraft is only asked about. */
    addonFile(id: string): Promise<IpcResult<AddonFileResult | null>>
    /** Adds the file of the latest question all the same. */
    addonFileAnyway(id: string): Promise<IpcResult<AddonFileResult>>
    /** What has a newer release on Modrinth, and the copy there is to go back to. Without the internet — nothing newer. */
    addonUpdates(id: string): Promise<IpcResult<AddonUpdates>>
    /** Everything from Modrinth gets its newest release, after a copy of the world. A working server gets them at its next start. */
    renewAddons(id: string): Promise<IpcResult<AddonUpdateResult>>
    /** The world, the settings and the plugins or mods as they are in the copy; what is there now becomes the copy. */
    restoreCopy(id: string): Promise<IpcResult<ServerAddon[]>>
    /** Joins the own server; one that does not work yet is started first and joined when it is ready. */
    playOwn(id: string): Promise<IpcResult<void>>
    serverLog(id: string): Promise<IpcResult<string[]>>
    openServerDir(id: string): Promise<IpcResult<void>>
    /** A code or share link from a friend. */
    add(code: string): Promise<IpcResult<FriendsState>>
    forget(code: string): Promise<IpcResult<FriendsState>>
    refresh(): Promise<IpcResult<FriendsState>>
    /** Direct connection only (no game): resolves with the localhost port. Used by tests and diagnostics. */
    connect(code: string): Promise<IpcResult<number>>
    /**
     * Gets the mods of the server first; the friend's state tells how it goes. `without` — the ids of the mods Modrinth does not know and the
     * player has agreed to go without.
     */
    play(code: string, without?: string[]): Promise<IpcResult<void>>
    disconnect(code: string): Promise<IpcResult<void>>
  }
  /** Third-party servers: added here or already in the game's Multiplayer list. */
  external: {
    state(): Promise<IpcResult<ExternalServersState>>
    /** Reads the game's list again and asks the servers; without `force` only those that were not asked lately. */
    refresh(force: boolean): Promise<IpcResult<ExternalServersState>>
    /** `host` or `host:port` as the player typed it. */
    add(address: string): Promise<IpcResult<ExternalServersState>>
    /** `version` null: the launcher chooses it by the server's answer. */
    update(address: string, name: string, version: string | null): Promise<IpcResult<ExternalServersState>>
    remove(address: string): Promise<IpcResult<ExternalServersState>>
    play(address: string): Promise<IpcResult<void>>
  }
  /** The mods a server has refused the game without; null — nothing to tell. */
  missingMods: {
    state(): Promise<IpcResult<MissingModsState | null>>
    install(): Promise<IpcResult<void>>
    dismiss(): Promise<IpcResult<void>>
  }
  on: {
    missingMods(cb: (state: MissingModsState | null) => void): Unsubscribe
    resume(cb: () => void): Unsubscribe
    externalState(cb: (state: ExternalServersState) => void): Unsubscribe
    friendsState(cb: (state: FriendsState) => void): Unsubscribe
    /** A friends link was opened: show the friends screen. */
    friendsOpen(cb: () => void): Unsubscribe
    gameState(cb: (state: GameState) => void): Unsubscribe
    /** Batched lines, at most 4 batches per second. */
    gameLog(cb: (lines: string[]) => void): Unsubscribe
    sessionChanged(cb: (session: SessionSummary) => void): Unsubscribe
    updateState(cb: (state: UpdateState) => void): Unsubscribe
    serversState(cb: (state: ServerListState) => void): Unsubscribe
    worldLink(cb: () => void): Unsubscribe
    joinLink(cb: () => void): Unsubscribe
  }
}

declare global {
  interface Window {
    launcher: LauncherBridge
  }
}
