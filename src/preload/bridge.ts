import type { LauncherBridge } from '@shared/ipc'

/** The slice of `ipcRenderer` the bridge needs. */
export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, listener: (event: unknown, ...args: never[]) => void): void
  removeListener(channel: string, listener: (event: unknown, ...args: never[]) => void): void
}

/**
 * Build the object exposed as `window.launcher`: a fixed set of functions, each tied to one channel. Channel names are
 * literals on purpose (the sandboxed preload must not pull zod in through `@shared/ipc` values); a unit test checks them
 * against `INVOKE_CHANNELS` / `PUSH_CHANNELS`.
 */
export function createBridge(ipc: IpcRendererLike): LauncherBridge {
  const call = <T>(channel: string, payload?: unknown): Promise<T> => (payload === undefined ? ipc.invoke(channel) : ipc.invoke(channel, payload)) as Promise<T>
  const subscribe = <T>(channel: string, cb: (value: T) => void): (() => void) => {
    const listener = (_e: unknown, value: T): void => cb(value)
    ipc.on(channel, listener as never)
    return () => ipc.removeListener(channel, listener as never)
  }
  return {
    app: { info: () => call('app:info') },
    settings: {
      get: () => call('settings:get'),
      update: (patch) => call('settings:update', patch),
      resourcePacks: () => call('settings:resourcePacks'),
    },
    session: {
      get: () => call('session:get'),
      setNickname: (nickname) => call('session:setNickname', { nickname }),
      selectAccount: (id) => call('session:selectAccount', { id }),
      signIn: (id) => call('session:signIn', { id }),
      cancelSignIn: () => call('session:cancelSignIn'),
      signOut: (id) => call('session:signOut', { id }),
      recheck: () => call('session:recheck'),
      openProfile: () => call('session:openProfile'),
    },
    versions: { list: (opts) => call('versions:list', { includeUnverified: opts.includeUnverified }) },
    mods: {
      search: (request) => call('mods:search', request),
      details: (request) => call('mods:details', request),
      translations: (request) => call('mods:translations', request),
      list: (version) => call('mods:list', { version }),
      change: (request) => call('mods:change', request),
      skipped: (version) => call('mods:skipped', { version }),
      turnOn: (version, key) => call('mods:turnOn', { version, key }),
      turnOffBroken: () => call('mods:turnOffBroken'),
      restorePrevious: () => call('mods:restorePrevious'),
      moveOffer: (version) => call('mods:moveOffer', { version }),
      movePlan: (version, from) => call('mods:movePlan', { version, ...(from === undefined ? {} : { from }) }),
      move: (version, from) => call('mods:move', { version, ...(from === undefined ? {} : { from }) }),
      stopMove: () => call('mods:stopMove'),
      hideMove: (version) => call('mods:hideMove', { version }),
    },
    plugins: { list: (kind, version) => call('plugins:list', { kind, version }) },
    configs: {
      list: (target) => call('configs:list', { target }),
      read: (target, path) => call('configs:read', { target, path }),
      save: (target, path, revision, text, force) => call('configs:save', { target, path, revision, text, force }),
      restore: (target, path, revision) => call('configs:restore', { target, path, revision }),
    },
    world: {
      takeLink: () => call('world:takeLink'),
      play: (world) => call('world:play', world),
    },
    join: {
      takeLink: () => call('join:takeLink'),
      play: (link) => call('join:play', link),
    },
    playtime: { intervals: (range) => call('playtime:intervals', range) },
    game: {
      state: () => call('game:state'),
      primary: () => call('game:primary'),
      install: () => call('game:install'),
      cancel: () => call('game:cancel'),
      stop: () => call('game:stop'),
      retry: () => call('game:retry'),
      refresh: () => call('game:refresh'),
      playServer: (serverId) => call('game:playServer', { serverId }),
    },
    servers: {
      state: () => call('servers:state'),
      refresh: () => call('servers:refresh'),
      refreshStatuses: () => call('servers:refreshStatuses'),
      players: (id) => call('servers:players', { id }),
      cancelWake: () => call('servers:cancelWake'),
    },
    wardrobe: {
      list: (accountId, kind, cursor) => call('wardrobe:list', { accountId, kind, cursor }),
      texture: (accountId, kind, id, revision) => call('wardrobe:texture', { accountId, kind, id, revision }),
      select: (accountId, kind, id, previousId) => call('wardrobe:select', { accountId, kind, id, previousId }),
    },
    java: { detect: () => call('java:detect'), validate: (path) => call('java:validate', { path }) },
    dialog: { pickJava: () => call('dialog:pickJava'), pickGameDir: () => call('dialog:pickGameDir') },
    shell: { openGameDir: () => call('shell:openGameDir'), openLogsDir: () => call('shell:openLogsDir') },
    screenshots: {
      list: () => call('screenshots:list'),
      image: (id, size) => call('screenshots:image', { id, size }),
      copy: (id) => call('screenshots:copy', { id }),
      shareTelegram: (id) => call('screenshots:shareTelegram', { id }),
      reveal: (id) => call('screenshots:reveal', { id }),
      trash: (id) => call('screenshots:trash', { id }),
      openFolder: () => call('screenshots:openFolder'),
    },
    diag: {
      collect: () => call('diag:collect'),
      recentLog: (req) => call('diag:recentLog', req.source === undefined ? { lines: req.lines } : { lines: req.lines, source: req.source }),
    },
    update: {
      state: () => call('update:state'),
      check: () => call('update:check'),
      apply: () => call('update:apply'),
      whatsNew: () => call('update:whatsNew'),
      dismissWhatsNew: () => call('update:dismissWhatsNew'),
    },
    friends: {
      state: () => call('friends:state'),
      create: (name, config, acceptEula) => call('friends:create', { name, config, acceptEula }),
      update: (id, config) => call('friends:update', { id, config }),
      start: (id) => call('friends:start', { id }),
      stop: (id) => call('friends:stop', { id }),
      remove: (id) => call('friends:delete', { id }),
      site: (id, on) => call('friends:site', { id, on }),
      operator: (id, nickname, on) => call('friends:operator', { id, nickname, on }),
      restart: (id) => call('friends:restart', { id }),
      addons: (id) => call('friends:addons', { id }),
      addonChange: (id, change) => call('friends:addonChange', { id, change }),
      addonFile: (id) => call('friends:addonFile', { id }),
      addonFileAnyway: (id) => call('friends:addonFileAnyway', { id }),
      addonUpdates: (id) => call('friends:addonUpdates', { id }),
      renewAddons: (id) => call('friends:renewAddons', { id }),
      restoreCopy: (id) => call('friends:restoreCopy', { id }),
      playOwn: (id) => call('friends:playOwn', { id }),
      serverLog: (id) => call('friends:serverLog', { id }),
      openServerDir: (id) => call('friends:openServerDir', { id }),
      add: (code) => call('friends:add', { code }),
      forget: (code) => call('friends:forget', { code }),
      refresh: () => call('friends:refresh'),
      connect: (code) => call('friends:connect', { code }),
      play: (code, without = []) => call('friends:play', { code, without }),
      disconnect: (code) => call('friends:disconnect', { code }),
    },
    external: {
      state: () => call('external:state'),
      refresh: (force) => call('external:refresh', { force }),
      add: (address) => call('external:add', { address }),
      update: (address, name, version) => call('external:update', { address, name, version }),
      remove: (address) => call('external:remove', { address }),
      play: (address) => call('external:play', { address }),
    },
    missingMods: {
      state: () => call('missing:state'),
      install: () => call('missing:install'),
      dismiss: () => call('missing:dismiss'),
    },
    on: {
      missingMods: (cb) => subscribe('missing:state', cb),
      resume: (cb) => subscribe('app:resume', cb),
      externalState: (cb) => subscribe('external:state', cb),
      friendsState: (cb) => subscribe('friends:state', cb),
      friendsOpen: (cb) => subscribe('friends:open', cb),
      gameState: (cb) => subscribe('game:state', cb),
      gameLog: (cb) => subscribe('game:log', cb),
      sessionChanged: (cb) => subscribe('session:changed', cb),
      updateState: (cb) => subscribe('update:state', cb),
      serversState: (cb) => subscribe('servers:state', cb),
      worldLink: (cb) => subscribe('world:link', cb),
      joinLink: (cb) => subscribe('join:link', cb),
    },
  }
}
