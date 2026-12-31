import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { FileLogger } from '@adapters/log/fileLogger'
import { AccountStore } from '@adapters/accounts/accountStore'
import type { SecretStorage } from '@adapters/accounts/accountStore'
import { McWorldApi } from '@adapters/accounts/mcWorld'
import { assertAllowedGameDir, assertSafeGameTree, resolvePaths } from '@adapters/paths'
import type { LauncherPaths } from '@adapters/paths'
import { FileSkinFiles } from '@adapters/skins/fileSkinFiles'
import { XmclInstaller } from '@adapters/xmcl/installer'
import { FileValidationCache } from '@adapters/xmcl/validationCache'
import { XmclJavaRuntime, managedJavaPath } from '@adapters/xmcl/javaRuntime'
import { XmclGameLauncher } from '@adapters/xmcl/launcher'
import { FileRunningGameRegistry, adoptGameProcess, inspectProcess } from '@adapters/xmcl/runningGame'
import { FileServersDat } from '@adapters/minecraft/serversDat'
import { ResourcePacks } from '@adapters/minecraft/resourcePacks'
import { FileServerListCache, HttpServerListSource } from '@adapters/servers/serverList'
import { LauncherJoins } from '@adapters/servers/launcherJoins'
import { HttpServerWakeSource } from '@adapters/servers/serverWake'
import { FileManifestCache, HttpVersionManifestSource, createJavaRequirementFetcher } from '@adapters/xmcl/versionManifest'
import { GameControllerImpl } from '@core/GameController'
import type { KeyValueStore, Logger, SystemInfo } from '@core/ports'
import { ApprovedJava } from '@core/services/ApprovedJava'
import { DiagnosticsServiceImpl } from '@core/services/DiagnosticsService'
import { InstallationServiceImpl } from '@core/services/InstallationService'
import { JavaServiceImpl } from '@core/services/JavaService'
import { Playtime } from '@core/services/Playtime'
import { FilePlaytimeStore } from '../adapters/playtime'
import { BackgroundPlaytime } from '../adapters/playtime/background'
import { LaunchServiceImpl } from '@core/services/LaunchService'
import { McWorldAccounts } from '@core/services/McWorldAccounts'
import { ProfileServiceImpl } from '@core/services/ProfileService'
import { SessionServiceImpl } from '@core/services/SessionService'
import { ServerServiceImpl } from '@core/services/ServerService'
import { SettingsServiceImpl } from '@core/services/SettingsService'
import { SkinService } from '@core/services/SkinService'
import { WardrobeService } from '@core/services/WardrobeService'
import { PluginService } from '@core/services/PluginService'
import { downloadRelease } from '@adapters/http/githubRelease'
import type { McWorldPlugin, PluginKind } from '@shared/plugins'
import { VersionServiceImpl } from '@core/services/VersionService'
import type { DiagnosticsService, ServerService, SettingsService, VersionService, JavaService } from '@core/services/types'
import { isLauncherError, LauncherError, toPublicError } from '@shared/errors'
import type { ErrorCode } from '@shared/errors'
import type { AppInfo } from '@shared/ipc'
import { SERVERS_URL } from '@shared/servers'
import { createRedactor } from '@shared/redact'
import type { ResourcePackChoice, ResourcePackSetId } from '@shared/resourcePacks'
import type { UpdateState } from '@shared/update'
import { JoinModFiles } from '@adapters/minecraft/joinMods'
import { BrokenMod } from '@core/services/BrokenMod'
import { MissingMods } from '@core/services/MissingMods'
import { ModCatalog } from '@adapters/minecraft/modCatalog'
import { appendFileSync } from 'node:fs'
import { HttpCoordinator } from '@adapters/p2p/coordinatorClient'
import { ensureServerJar } from '@adapters/hosting/serverJars'
import { freePort, spawnServer } from '@adapters/hosting/serverProcess'
import { HostedServerController } from '@core/services/HostedServer'
import { FriendsService } from '@core/services/FriendsService'
import { ExternalServers } from '@core/services/ExternalServers'
import { JoinLinks } from '@core/services/JoinLinks'
import { pingServer } from '@adapters/servers/serverPing'
import type { NetPort } from '@core/services/FriendsService'
import { LauncherLink } from '@core/services/LauncherLink'
import type { LinkSocketLike, LinkTicket } from '@core/services/LauncherLink'
import { OwnServerActions } from '@core/services/OwnServerActions'
import { ownServerFiles } from '@adapters/hosting/ownServerFiles'
import { ServerAddons } from '@adapters/hosting/serverAddons'
import { ConfigFiles } from '@adapters/config/configFiles'
import type { ConfigPlace, UpdateWatch } from '@core/services/Addons'
import type { ConfigDocument, ConfigEntry, ConfigTarget } from '@shared/configs'
import { serverCopy } from '@adapters/hosting/serverCopy'
import { MC_WORLD_ORIGIN } from '@adapters/accounts/mcWorld'
import { COORDINATOR_URL } from '@shared/friends'
import { Modrinth } from '@adapters/minecraft/modrinth'
import { CatalogTranslations, McWorldCatalogTranslator } from '@adapters/minecraft/catalogTranslations'
import type { CatalogDetails, CatalogTranslation, CatalogTranslationRequest, ModChange, ModDetailsRequest, ModList, ModMove, ModMoveOffer, ModPage, ModSearch, SkippedMod } from '@shared/mods'

export interface ContainerInput {
  /** `app.getPath('userData')` after `app.setName('MC World Launcher')`. */
  userDataDir: string
  home: string
  appVersion: string
  system: SystemInfo
  /** The persistent store (electron-store in production). */
  store: KeyValueStore
  /** Dev only: the next `primary()` fails with this code. The caller passes it only in development builds. */
  fakeError?: ErrorCode | undefined
  /** Current state of the launcher self-update, for the diagnostics report (the service is built after the container). */
  updateState?: (() => UpdateState) | undefined
  /** Where the MC-World server list comes from (the site's API unless a local test build overrides it). */
  serversUrl?: string | undefined
  accountPlatform?: { secrets: SecretStorage; openExternal(url: string): Promise<void> }
  /** The MC World site for sign-in and the wardrobe. Only a local test build (`--mode e2e`) passes a mock origin. */
  siteOrigin?: string | undefined
  /** Test builds only: answers for GitHub releases. */
  releaseFetch?: typeof fetch | undefined
  /** The hidden network window for the experimental friends servers (Electron); without it nothing can connect. */
  net?: NetPort | undefined
  /** The launcher is installing its update: no server may start. */
  isUpdating?: (() => boolean) | undefined
  /** Test builds only: another coordinator, and/or offer only one ICE candidate type. */
  coordinatorUrl?: string | undefined
  onlyCandidates?: string | undefined
}

export interface Container {
  paths: LauncherPaths
  logger: Logger & { tail(lines: number): string[] }
  redact: (text: string) => string
  appInfo: AppInfo
  settings: SettingsService
  session: SessionServiceImpl
  /** Present when accounts are available (Electron with secure storage). */
  wardrobe?: WardrobeService | undefined
  listResourcePacks(): Promise<ResourcePackChoice[]>
  mods: {
    search(request: ModSearch): Promise<ModPage>
    details(request: ModDetailsRequest): Promise<CatalogDetails>
    translations(request: CatalogTranslationRequest): Promise<CatalogTranslation[]>
    list(version: string): Promise<ModList>
    change(request: ModChange): Promise<ModList>
    skipped(version: string): Promise<SkippedMod[]>
    turnOn(version: string, key: string): Promise<SkippedMod[]>
    turnOffBroken(): Promise<void>
    restorePrevious(): Promise<void>
    moveOffer(version: string): Promise<ModMoveOffer | null>
    movePlan(version: string, from?: string): Promise<ModMove>
    move(version: string, from?: string): Promise<ModMove>
    stopMove(): void
    hideMove(version: string): Promise<void>
  }
  /** The MC World catalog; null — it is not for this player. */
  plugins: { list(place: { kind: PluginKind; version: string }): Promise<McWorldPlugin[] | null> }
  /** Settings files of mods and plugins. */
  configs: {
    list(target: ConfigTarget): Promise<ConfigEntry[]>
    read(target: ConfigTarget, path: string): Promise<ConfigDocument>
    save(target: ConfigTarget, path: string, revision: string, text: string, force: boolean): Promise<ConfigDocument>
    restore(target: ConfigTarget, path: string, revision: string): Promise<ConfigDocument>
  }
  versions: VersionService
  java: JavaService
  servers: ServerService
  playtime: Playtime
  diagnostics: DiagnosticsService
  controller: GameControllerImpl
  /** Call with a path that came out of the native file dialog (and nothing else). */
  approveJava: (path: string) => void
  /** Experimental servers for friends. */
  friends: FriendsService
  /** Third-party servers. */
  external: ExternalServers
  /** Links that start the game on one server. */
  joinLinks: JoinLinks
  /** The mods a server has refused the game without. */
  missingMods: MissingMods
  /** The connection to the MC World site; it does nothing until `start`. */
  link: LauncherLink
}

/** Composition root: builds adapters and services (ARCHITECTURE §3). Electron-free so tests can build it with a temp dir. */
export function createContainer(input: ContainerInput): Container {
  const paths = resolvePaths(input.userDataDir)
  mkdirSync(paths.logsDir, { recursive: true })
  const clock = { now: Date.now }
  const redact = createRedactor({ home: input.home })
  const logger = new FileLogger({ file: paths.launcherLog, redact, clock })
  logger.info('launcher starting', { version: input.appVersion, platform: input.system.platform, arch: input.system.arch, memoryMb: input.system.totalMemoryMb })

  const approvedJava = new ApprovedJava(input.store)
  const settings = new SettingsServiceImpl({
    store: input.store,
    system: input.system,
    defaultGameDir: paths.defaultGameDir,
    logger,
    clock,
    assertGameDir: (dir) => void assertAllowedGameDir(dir, input.home, process.env['APPDATA']),
    assertCustomJava: (path) => {
      if (!approvedJava.isApproved(path)) throw new LauncherError('SETTINGS_INVALID', { params: { field: 'java.path', reason: 'choose the file with the dialog' } })
    },
  })
  // What install, launch and Java resolution see: the game folder is re-checked on EVERY read (links and the saved value can
  // change after the setting was accepted), not just when it is saved.
  const guardedSettings: SettingsService = {
    get: () => {
      const s = settings.get()
      assertSafeGameTree(s.gameDir, input.home, process.env['APPDATA'])
      return s
    },
    update: (patch) => settings.update(patch),
    limits: () => settings.limits(),
    onChange: (cb) => settings.onChange(cb),
  }
  const accountPlatform = input.accountPlatform
  const siteApi = accountPlatform && new McWorldApi(accountPlatform.openExternal, fetch, input.siteOrigin)
  const accounts = accountPlatform && siteApi && new McWorldAccounts(
    new AccountStore(join(input.userDataDir, 'accounts.json'), accountPlatform.secrets),
    siteApi,
    () => {
      // Drop the previous account's private textures before anyone hears about the switch.
      wardrobe?.syncAccount()
      session.publish()
    },
  )
  const wardrobe: WardrobeService | undefined = accounts && siteApi && new WardrobeService(accounts, siteApi)
  const session: SessionServiceImpl = new SessionServiceImpl(new ProfileServiceImpl(settings), accounts)

  const versions = new VersionServiceImpl({
    source: new HttpVersionManifestSource(),
    cache: new FileManifestCache(paths.manifestCache),
    clock,
    logger,
  })
  const installer = new XmclInstaller({ validation: new FileValidationCache(join(paths.cacheDir, 'validated.json')) })
  const installation = new InstallationServiceImpl({ installer, versions, settings: guardedSettings, logger })
  const java = new JavaServiceImpl({
    settings: guardedSettings,
    isApprovedCustom: (p) => approvedJava.isApproved(p),
    fetchRequirement: createJavaRequirementFetcher((id) => versions.getMeta(id)),
    installer,
    runtime: new XmclJavaRuntime(),
    system: input.system,
    runtimesDir: paths.runtimesDir,
    managedJavaPath: (dir) => managedJavaPath(dir, input.system.platform),
    logger,
  })
  const serversDat = new FileServersDat()
  const servers = new ServerServiceImpl({
    source: new HttpServerListSource(input.serversUrl),
    wakeSource: new HttpServerWakeSource(input.serversUrl),
    cache: new FileServerListCache(join(paths.cacheDir, 'servers.json')),
    file: serversDat,
    store: input.store,
    clock,
    logger,
  })

  const playtime = new Playtime(
    new FilePlaytimeStore(join(paths.userData, 'playtime.json')),
    undefined,
    new BackgroundPlaytime(join(paths.userData, 'playtime-sessions')),
  )
  const launch = new LaunchServiceImpl({
    playtime,
    launcher: new XmclGameLauncher({ logger, redact, joins: new LauncherJoins({
      origin: new URL(input.serversUrl ?? SERVERS_URL).origin,
      version: input.appVersion,
      os: input.system.platform,
      servers: () => servers.state().servers,
      finished: (joined) => external.gameJoined(joined),
    }) }),
    settings: guardedSettings,
    logger,
    registry: new FileRunningGameRegistry(join(input.userDataDir, 'running-game.json')),
    inspect: inspectProcess,
    adopt: (pid) => adoptGameProcess(pid),
    clock,
  })

  const diagnostics = new DiagnosticsServiceImpl({
    paths: { logsDir: paths.logsDir, launcherLog: paths.launcherLog },
    redact,
    clock,
    logger,
    launcherTail: (n) => logger.tail(n),
    appVersion: input.appVersion,
    system: input.system,
    settings,
    updateLine: () => {
      const u = input.updateState?.() ?? { kind: 'idle' as const }
      const detail = 'version' in u ? ` ${u.version}` : u.kind === 'error' ? ` ${u.code}` : ''
      return `Launcher update: ${u.kind}${detail}`
    },
    snapshot: async () => {
      const id = settings.get().selectedVersion
      const installStatus = await installation.status(id).catch(() => 'unknown')
      const resolution = await java.resolve(id).catch((e: unknown) => `unavailable (${e instanceof Error ? e.message : String(e)})`)
      const javaLine =
        typeof resolution === 'string'
          ? resolution
          : 'found' in resolution
            ? `${resolution.found.path} ${resolution.found.version} ${resolution.found.arch} (${resolution.found.source})`
            : `not installed yet (needs ${resolution.missing.component}, Java ${resolution.missing.major})`
      return { installStatus, java: javaLine }
    },
  })

  const skins = new SkinService({ files: new FileSkinFiles(), store: input.store, logger })
  const modrinth = new Modrinth()
  const plugins = new PluginService({ accounts, api: siteApi, download: (file, destination, transfer) => downloadRelease(input.releaseFetch ?? fetch, file, destination, transfer), logger })
  const serverMods = join(paths.userData, 'server-mods')
  const mods: ModCatalog = new ModCatalog(join(paths.userData, 'catalog-mods'), modrinth, plugins, serverMods, undefined, undefined, (gameDir, version) => joinMods.turnedOff(gameDir, version))
  /** The mods of the latest start; `updated` — nothing has started with them since an update that can be taken back. */
  let latest: { gameDir: string; version: string; updated: boolean } | null = null
  const updateMods = async (version: string, watch: Omit<UpdateWatch, 'failed'>): Promise<void> => {
    const failed = (mod: string, e: unknown) => {
      if (!watch.signal?.aborted) logger.warn('a mod was not updated', { mod, error: toPublicError(e).code, details: toPublicError(e).details })
    }
    try {
      await mods.update(guardedSettings.get().gameDir, version, { ...watch, failed })
    } catch (e) {
      failed('all', e)
    }
  }
  const joinMods: JoinModFiles = new JoinModFiles(serverMods, mods, modrinth, () => guardedSettings.get().gameDir, input.store)
  const brokenMod = new BrokenMod({
    culprit: (log) => joinMods.culprit(log),
    turnOff: (log) => joinMods.turnOffCulprit(log, (gameDir, version, path) => mods.disableFile(gameDir, version, path)),
    updated: () => latest?.updated === true,
    works: () => {
      if (latest?.updated) void mods.approve(latest.gameDir, latest.version).catch((e: unknown) => logger.warn('could not note that the updated mods work', { error: String(e) }))
    },
  })
  const translations = new CatalogTranslations(input.store, new McWorldCatalogTranslator(input.siteOrigin))
  const resourcePacks = new ResourcePacks(logger, input.siteOrigin)
  const loadResourcePacks = async (selected?: ResourcePackSetId) => {
    const accountId = accounts?.selected
    const account = accounts?.summaries().find(({ id }) => id === accountId)
    if (!accounts || !account || (account.needsLogin && !account.offlineFallback)) return resourcePacks.catalog(undefined, selected)
    // A grant whose rotation was interrupted offline cannot tell us whether the set still exists.
    if (account.offlineFallback) throw new LauncherError('ACCOUNT_UNAVAILABLE')
    try {
      return await accounts.forSelected(account.id, (token) => resourcePacks.catalog(token, selected))
    } catch (error) {
      if (isLauncherError(error) && error.code === 'ACCOUNT_REAUTH_REQUIRED') return resourcePacks.catalog(undefined, selected)
      throw error
    }
  }

  const controller = new GameControllerImpl({
    settings,
    installation,
    java,
    launch,
    session,
    diagnostics,
    logger,
    clock,
    fakeError: input.fakeError,
    redact,
    recover: () => launch.recover(),
    // A server's version: any release the manifest lists (installed on Play), or one already installed (offline start).
    versionAvailable: async (id) =>
      (await versions.list({ includeUnverified: true }).then((list) => list.items.some((item) => item.id === id), () => false)) ||
      (await installation.status(id).catch(() => 'missing')) === 'installed',
    // The game folder is re-checked (guardedSettings) before servers.dat in it is written.
    servers: {
      find: (id) => servers.find(id),
      prepareJoin: (server, signal) => servers.prepareJoin(server, signal),
      syncGameDir: async () => {
        // MC World first: it says which addresses are its own. Its failure does not keep the player's servers out of the game.
        await servers.syncGameDir(guardedSettings.get().gameDir).finally(() => external.sync(true))
      },
    },
    // The game folder is re-checked (guardedSettings) before Fabric and the skin mod are written into it.
    skins: {
      prepare: async (versionId, server) => {
        const { gameDir } = guardedSettings.get()
        const catalog = await mods.prepare(gameDir, versionId)
        latest = { gameDir, version: versionId, updated: await mods.restorable(gameDir, versionId).catch(() => false) }
        const profile = await skins.prepare(versionId, gameDir)
        // After the skin mod: it is one of the files in `mods/`.
        const other = server?.own ? await joinMods.atHand(versionId, server.own).catch(() => []) : []
        const all = [...(server?.mods ?? []), ...other], extra = server ? missingMods.modsFor(server.key, versionId) : []
        const needed = await joinMods.prepare(versionId, { mods: all }, extra) ?? catalog
        // Without Fabric nobody reads `mods/`, so there is nothing to leave out either.
        if (!needed || (profile.versionId === versionId && !catalog && !all.length && !extra.length)) return profile
        if (profile.versionId !== needed.fabricId) throw new LauncherError('MOD_UNAVAILABLE')
        return { ...needed, versionId: profile.versionId }
      },
    },
    brokenMod,
    updateMods: (versionId, progress) => updateMods(versionId, { progress }),
    resourcePacks: {
      prepare: (versionId) => {
        const { gameDir, resourcePack } = guardedSettings.get()
        return resourcePacks.prepare(gameDir, versionId, resourcePack, loadResourcePacks)
      },
    },
  })
  const missingMods: MissingMods = new MissingMods({ store: input.store, files: joinMods, joined: () => controller.joined(), logger })
  diagnostics.onGameLine((_stream, line) => missingMods.gameLine(line))
  diagnostics.onGameLine((_stream, line) => brokenMod.gameLine(line))
  const gameActive = () => ['launching', 'running', 'stopping'].includes(controller.state().kind)
  const external: ExternalServers = new ExternalServers({
    store: input.store,
    file: serversDat,
    ping: (address, protocol) => pingServer(address, { protocol }),
    releases: async () => (await versions.list({ includeUnverified: true })).items.map((item) => item.id),
    selectedVersion: () => settings.get().selectedVersion,
    gameDir: () => guardedSettings.get().gameDir,
    reserved: (dir) => servers.reservedAddresses(dir),
    gameActive,
    play: (target, version) => controller.playAt(target, version),
    clock,
    logger,
  })
  servers.onChange(external.publish)
  diagnostics.onGameLine((_stream, line) => external.gameLine(line, controller.joinTarget()))
  let gameWasActive = false
  controller.subscribe(() => {
    const active = gameActive()
    if (gameWasActive && !active) external.gameEnded()
    gameWasActive = active
  })
  let listFolder = settings.get().gameDir
  settings.onChange(({ gameDir }) => {
    if (gameDir !== listFolder) void external.sync()
    else external.publish()
    listFolder = gameDir
  })
  const hostedServer = new HostedServerController({
    ensureJava: (versionId, signal) => java.ensure(versionId, () => undefined, signal),
    ensureJar: (dir, config, features, onProgress, signal, running) => ensureServerJar({ getMeta: (id) => versions.getMeta(id) }, dir, config.version, config.type, features, onProgress, signal, running),
    spawn: spawnServer,
    freePort,
    // A small server for a few friends: a quarter of the game's memory budget is plenty, within 1-3 GB.
    memoryMb: () => Math.min(3072, Math.max(1024, Math.round(input.system.totalMemoryMb / 8 / 512) * 512)),
    logger,
  })
  const noNet: NetPort = { send: async () => { throw new LauncherError('P2P_FAILED', { details: 'no network window' }) }, onEvent: () => () => undefined }
  const coordinatorUrl = input.coordinatorUrl ?? COORDINATOR_URL
  const coordinator = new HttpCoordinator(coordinatorUrl)
  const friends = new FriendsService({
    store: input.store,
    server: hostedServer,
    net: input.net ?? noNet,
    coordinator,
    coordinatorUrl,
    beforeStart: () => {
      if (input.isUpdating?.()) throw new LauncherError('CANCELLED')
    },
    onlyCandidates: input.onlyCandidates,
    serversDir: join(paths.userData, 'servers'),
    copy: serverCopy,
    addons: new ServerAddons(modrinth, undefined, plugins),
    mods: joinMods,
    // The files of an open game are not touched.
    updateMods: async (version, watch) => { if (!gameActive()) await updateMods(version, watch) },
    nickname: () => session.get().nickname,
    account: () => accounts?.signedIn?.key ?? null,
    withAccountToken: (use) => {
      const id = accounts?.selected
      return accounts && id ? accounts.forSelected(id, use) : null
    },
    play: (target, version, needed, serverName) => controller.playAt(target, version, needed, serverName),
    onGameStopped: (cb) => {
      let running = false
      return controller.subscribe((s) => {
        const now = s.kind === 'running' || s.kind === 'launching' || s.kind === 'stopping'
        if (running && !now) cb()
        running = now
      })
    },
    logger,
    record: (entry) => {
      try {
        appendFileSync(join(paths.logsDir, 'p2p.jsonl'), `${JSON.stringify(entry)}\n`)
      } catch {
        // measurement only
      }
    },
  })
  friends.recover()
  const actions = new OwnServerActions({
    friends,
    server: hostedServer,
    files: ownServerFiles,
    siteOrigin: input.siteOrigin ?? MC_WORLD_ORIGIN,
    download: (file) => {
      const id = accounts?.selected
      if (!accounts || !siteApi || !id) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
      return accounts.forSelected(id, (token) => siteApi.serverFile(token, file))
    },
    logger,
  })
  const link = new LauncherLink({
    store: input.store,
    account: () => accounts?.signedIn?.id ?? null,
    ticket: async (device): Promise<LinkTicket> => {
      const id = accounts?.selected
      if (!accounts || !id) return { problem: 'none' }
      try {
        return await accounts.forSelected(id, (token) => coordinator.linkTicket(token, device))
      } catch (e) {
        return { problem: isLauncherError(e) && e.code === 'ACCOUNT_REAUTH_REQUIRED' ? 'denied' : 'offline' }
      }
    },
    socket: (ticket) => new WebSocket(`${coordinatorUrl.replace(/^http/, 'ws')}/v1/link/socket?ticket=${encodeURIComponent(ticket)}`) as unknown as LinkSocketLike,
    servers: () => friends.linkServers(),
    perform: (serverId, action) => actions.perform(serverId, action),
    onState: (state) => friends.setLink(state),
    logger,
  })
  const configs = new ConfigFiles(join(paths.userData, 'config-previous'))
  // The game folder is re-checked (guardedSettings) on every use.
  const gameConfigs = async (version: string): Promise<ConfigPlace> => {
    const { gameDir } = guardedSettings.get()
    return { dir: gameDir, base: 'config', owners: await mods.owners(gameDir, version) }
  }
  const configPlace = (target: ConfigTarget) => (target.kind === 'server' ? friends.configs(target.id) : gameConfigs(target.version))
  const editConfig = async (target: ConfigTarget, revision: string, work: (place: ConfigPlace) => Promise<ConfigDocument>) =>
    target.kind === 'server' ? friends.editConfigs(target.id, revision, work) : work(await gameConfigs(target.version))
  session.onChange(friends.accountChanged)
  session.onChange(link.sync)
  friends.onChange(link.publish)

  /** The game folder, when the mods of this version may change now. */
  const modsFolder = (version: string): string => {
    const { gameDir, selectedVersion } = guardedSettings.get(), { kind } = controller.state()
    if (selectedVersion !== version) throw new LauncherError('INVALID_INPUT')
    if (kind !== 'idle' && kind !== 'error') throw new LauncherError('ALREADY_RUNNING')
    return gameDir
  }

  return {
    paths,
    logger,
    redact,
    appInfo: { version: input.appVersion, platform: input.system.platform, arch: input.system.arch, totalMemoryMb: input.system.totalMemoryMb },
    settings,
    session,
    wardrobe,
    listResourcePacks: async () => (await loadResourcePacks()).packs.map(({ id, name }) => ({ id, name })),
    mods: {
      search: (request) => mods.search(request),
      details: (request) => modrinth.details(request),
      translations: (request) => translations.get(request),
      list: (version) => mods.list(guardedSettings.get().gameDir, version),
      change: (request) => mods.change(modsFolder(request.version), request),
      skipped: (version) => joinMods.skipped(version),
      turnOn: async (version, key) => {
        joinMods.turnOn(version, key)
        return joinMods.skipped(version)
      },
      turnOffBroken: async () => {
        const state = controller.state()
        if (state.kind !== 'error' || state.error.code !== 'MOD_FAILED') throw new LauncherError('INVALID_INPUT', { details: 'the game has not failed because of a mod' })
        await brokenMod.turnOff()
        await controller.refresh()
      },
      restorePrevious: async () => {
        const state = controller.state(), { gameDir } = guardedSettings.get()
        if (state.kind !== 'error' || state.error.code !== 'UPDATE_FAILED' || latest?.gameDir !== gameDir) throw new LauncherError('INVALID_INPUT', { details: 'the game has not failed after an update' })
        await mods.restore(gameDir, latest.version)
        await controller.refresh()
      },
      moveOffer: (version) => mods.moveOffer(guardedSettings.get().gameDir, version),
      movePlan: (version, from) => mods.movePlan(guardedSettings.get().gameDir, version, from),
      move: (version, from) => mods.move(modsFolder(version), version, from),
      stopMove: () => mods.stopMove(guardedSettings.get().gameDir),
      hideMove: (version) => mods.hideMove(guardedSettings.get().gameDir, version),
    },
    plugins: { list: (place) => plugins.list(place) },
    configs: {
      list: async (target) => configs.list(await configPlace(target)),
      read: async (target, path) => configs.read(await configPlace(target), path),
      save: (target, path, revision, text, force) => editConfig(target, revision, (place) => configs.save(place, path, text, revision, force)),
      restore: (target, path, revision) => editConfig(target, revision, (place) => configs.restore(place, path, revision)),
    },
    versions,
    java,
    servers,
    diagnostics,
    playtime,
    controller,
    approveJava: (path) => approvedJava.approve(path),
    friends,
    external,
    joinLinks: new JoinLinks({ game: controller, servers, friends, external, logger }),
    missingMods,
    link,
  }
}
