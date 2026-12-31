import type { MissingModsState } from '@shared/friendMods'
import { ERROR_CODES, publicError } from '@shared/errors'
import type { ErrorCode } from '@shared/errors'
import { ipcPayloadSchemas } from '@shared/ipc'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type { InstalledMod, ModMove, MovingMod, SkippedMod, SourceKind } from '@shared/mods'
import type { GameEvent, GameState } from '@shared/lifecycle'
import { EMPTY_SERVER_LIST_STATE } from '@shared/servers'
import { WORKSHOP_PACK_NAME } from '@shared/resourcePacks'
import type { ServerListState } from '@shared/servers'
import type { SessionSummary, WorldAccount } from '@shared/session'
import { applySettingsPatch, defaultSettings, settingsLimits, settingsSchemaFor } from '@shared/settings'
import type { UpdateState } from '@shared/update'
import type { VersionList } from '@shared/versions'
import type { WardrobeCape, WardrobeKind, WardrobeSkin } from '@shared/wardrobe'
import { isBusy, reduce } from '../../core/lifecycle'
import defaultSkin from '../assets/default-skin.png'
import previewSkin from './assets/preview-skin.png'
import previewCape from './assets/preview-cape.png'
import changelog from '../../../CHANGELOG.md?raw'
import { parseReleaseNotes } from '@shared/releaseNotes.mjs'
import { samplePlugins } from './fakePlugins'
import { createFakeConfigs } from './fakeConfigs'
import { createFakeExternal } from './fakeExternal'
import { createFakeFriends, sampleAddons } from './fakeFriends'

declare const __MCWL_FAKE_ERROR__: string

const ok = <T>(value: T): IpcResult<T> => ({ ok: true, value })
const fail = (code: ErrorCode, params?: Record<string, string | number>) => ({
  ok: false as const,
  error: publicError(code, params),
})

function events<T>() {
  const listeners = new Set<(value: T) => void>()
  return {
    subscribe(callback: (value: T) => void) {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    },
    emit(value: T) {
      listeners.forEach((listener) => listener(value))
    },
  }
}

const java = {
  path: '/Library/Java/JavaVirtualMachines/jdk-21.jdk/Contents/Home/bin/java',
  version: '21.0.13',
  major: 21,
  arch: 'arm64' as const,
}
const totalMemoryMb = 16384
const gameDir = '/Users/Player/Library/Application Support/MC World Launcher/game'
const sampleProgress = {
  step: 'game',
  phase: 'libraries',
  doneBytes: 312 * 1048576,
  totalBytes: 604 * 1048576,
  doneFiles: 1840,
  totalFiles: 3912,
} as const
const sampleGameLog = (nickname: string | null) => [
  `[INFO] Render thread: Setting user: ${nickname ?? 'Steve'}`,
  '[INFO] Render thread: OpenAL initialized',
  '[WARN] Render thread: A shader uniform was skipped',
  '[INFO] Render thread: Sound engine started',
  '[stderr] Sample diagnostic line',
]
const sampleServers: ServerListState['servers'] = [
  { id: 'survival', name: 'MC World: Выживание', address: 'play.mc-world.example', port: null, version: '26.3', status: 'online', players: { online: 3, max: 20 } },
  { id: 'creative', name: 'Креатив с друзьями', address: 'creative.mc-world.example', port: 25570, version: '1.21.1', status: 'starting', players: null },
  { id: 'minigames', name: 'Мини-игры', address: 'mini.mc-world.example', port: null, version: '26.3', status: 'offline', players: null },
]
const serverScenarios: Record<string, ServerListState> = {
  list: { servers: sampleServers, source: 'network', fetchedAt: Date.now(), loading: false, failed: false },
  loading: { ...EMPTY_SERVER_LIST_STATE, loading: true },
  failed: { ...EMPTY_SERVER_LIST_STATE, failed: true },
  stale: { servers: sampleServers, source: 'cache', fetchedAt: Date.now() - 86_400_000, loading: false, failed: true },
  empty: { servers: [], source: 'network', fetchedAt: Date.now(), loading: false, failed: false },
}

const launcherLog = [
  '[INFO] MC World Launcher 0.1.0',
  '[INFO] Версия Minecraft 1.21.1',
  '[WARN] Используется тестовый режим',
]

export function createFakeBridge(initial: GameState = { kind: 'idle', install: 'missing' }) {
  const fakeFriends = createFakeFriends(typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('friends'))
  const fakeExternal = createFakeExternal(typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('external'))
  // `?missing=found|unknown`: a server has just refused the game without its mods.
  const missing = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('missing')
  let missingMods: MissingModsState | null = missing ? { mods: [{ id: 'xaerominimap', title: missing === 'found' ? "Xaero's Minimap" : null }], status: 'ready' } : null
  const missingListeners = new Set<(state: MissingModsState | null) => void>()
  const setMissingMods = (next: MissingModsState | null) => {
    missingMods = next
    for (const cb of missingListeners) cb(next)
  }
  let game = initial
  let install = game.kind === 'idle' ? game.install : 'missing'
  let missingJava = false
  const machineSchema = settingsSchemaFor(settingsLimits(totalMemoryMb))
  let settings = { ...defaultSettings({ totalMemoryMb, gameDir }), profile: { username: 'Steve' } }
  const previewUuid = '336edf2f-5440-3042-a4c9-f112227e3de9'
  let session: SessionSummary = { nickname: 'Steve', uuid: previewUuid }
  let manifest: 'network' | 'cache' | 'unavailable' = 'network'
  let timer: ReturnType<typeof setTimeout> | undefined
  let gameLog: string[] = []
  const states = events<GameState>()
  const sessions = events<SessionSummary>()
  const logs = events<string[]>()
  const updates = events<UpdateState>()
  let update: UpdateState = { kind: 'idle' }
  let serverState: ServerListState = serverScenarios['list']!
  const serverEvents = events<ServerListState>()
  function setServers(next: ServerListState) {
    serverState = next
    serverEvents.emit(next)
  }
  function setUpdate(next: UpdateState) {
    update = next
    updates.emit(next)
  }

  function setGame(next: GameState) {
    game = next
    if (next.kind === 'idle') install = next.install
    if (next.kind === 'launching' || next.kind === 'running') install = 'installed'
    states.emit(next)
  }

  function dispatch(event: GameEvent): IpcResult<void> {
    const next = reduce(game, event)
    if (next.effect?.type === 'REJECTED') return fail(next.effect.code)
    if (next.state !== game) {
      setGame(next.state)
      if (event.type !== 'PROGRESS') drive(next.state)
    }
    return ok(undefined)
  }

  function drive(state: GameState) {
    clearTimeout(timer)
    if (state.kind === 'checking') {
      timer = setTimeout(() => {
        if (manifest === 'unavailable') {
          dispatch({ type: 'FAIL', error: publicError('MANIFEST_UNAVAILABLE'), retry: 'check' })
        } else {
          dispatch({ type: 'CHECKED', status: missingJava && install === 'installed' ? 'partial' : install })
        }
      }, 280)
    } else if (state.kind === 'installing') {
      startInstall(state.thenPlay)
    } else if (state.kind === 'launching') {
      timer = setTimeout(() => {
        if (!session.nickname) {
          dispatch({ type: 'FAIL', error: publicError('NICKNAME_REQUIRED'), retry: 'play' })
          return
        }
        gameLog = sampleGameLog(session.nickname)
        dispatch({ type: 'STARTED', pid: 4321, startedAt: Date.now() })
        logs.emit(gameLog)
      }, 500)
    } else if (state.kind === 'stopping') {
      timer = setTimeout(() => dispatch({ type: 'EXITED', code: 0 }), 500)
    }
  }

  function startInstall(thenPlay: boolean) {
    if (manifest !== 'network') {
      timer = setTimeout(
        () =>
          dispatch({
            type: 'FAIL',
            error: publicError('NETWORK_OFFLINE'),
            retry: thenPlay ? 'play' : 'install',
          }),
        280,
      )
      return
    }

    const fixture = missingJava
      ? ({ step: 'java', phase: 'runtime', totalBytes: 120 * 1048576, totalFiles: 120 } as const)
      : sampleProgress
    let done = 0

    function tick() {
      dispatch({
        type: 'PROGRESS',
        progress: {
          ...fixture,
          doneBytes: (done * fixture.totalBytes) / 100,
          doneFiles: Math.floor((done * fixture.totalFiles) / 100),
        },
      })
      if (done === 100) {
        missingJava = false
        install = 'installed'
        dispatch({ type: 'INSTALLED' })
      } else {
        done += 10
        timer = setTimeout(tick, 450)
      }
    }

    timer = setTimeout(tick, 180)
  }

  function primary() {
    if (!isBusy(game) && !session.nickname) {
      return dispatch({ type: 'FAIL', error: publicError('NICKNAME_REQUIRED'), retry: 'play' })
    }
    return dispatch({ type: 'PLAY' })
  }

  function invalidSettings(first: { path: PropertyKey[]; message: string } | undefined, field: string) {
    return fail('SETTINGS_INVALID', {
      field: first?.path.map(String).join('.') || field,
      reason: first?.message ?? 'invalid',
    })
  }

  async function setNickname(nickname: string) {
    if (!ipcPayloadSchemas['session:setNickname'].safeParse({ nickname }).success)
      return fail('INVALID_INPUT')
    session = { ...session, nickname, uuid: previewUuid }
    settings = applySettingsPatch(settings, { profile: { username: nickname } })
    sessions.emit(session)
    return ok(session)
  }

  // Wardrobe: two skins and two capes; `wardrobe.mode` switches to the empty or failing states.
  const wardrobe = {
    mode: 'ready' as 'ready' | 'empty' | 'error' | 'noProfile',
    active: { skins: 'a5f8a5d2-0a51-4f0e-9c9a-5b0f8a3c1d01', capes: null } as Record<WardrobeKind, string | null>,
    skins: [
      { id: 'a5f8a5d2-0a51-4f0e-9c9a-5b0f8a3c1d01', name: 'Лесной', model: 'classic', revision: 1 },
      { id: 'a5f8a5d2-0a51-4f0e-9c9a-5b0f8a3c1d02', name: 'Закат', model: 'slim', revision: 3 },
    ].map((item) => ({ ...item, width: 64, height: 64, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' })) as WardrobeSkin[],
    capes: [
      { id: 'c1a2b3c4-0a51-4f0e-9c9a-5b0f8a3c1d01', name: 'Огонь', elytra: true, revision: 1 },
    ].map((item) => ({ ...item, width: 64, height: 32, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' })) as WardrobeCape[],
  }
  const wardrobeFailure = () =>
    wardrobe.mode === 'error' ? fail('ACCOUNT_UNAVAILABLE') : null

  const sampleMods = {
    mod: { id: 'AANobbMI', title: 'Sodium', description: 'Оптимизация рендеринга Minecraft.', icon: null, downloads: 265_000_000 },
    resourcepack: { id: 'RLUn97gP', title: 'Faithful 32x', description: 'Привычный вид игры, но чётче.', icon: null, downloads: 9_000_000 },
    shader: { id: 'HVnmMxH1', title: 'Complementary Shaders - Reimagined', description: 'Красивые шейдеры для любого компьютера.', icon: null, downloads: 12_000_000 },
  }
  const samplesOf = (kind: SourceKind) => (kind === 'plugin' || kind === 'server-mod' ? sampleAddons[kind] : [sampleMods[kind]])
  const installedMods = new Map<string, InstalledMod>()
  const modList = (version: string) => ({
    supported: true,
    items: installedMods.has(`mod:${version}`) ? [installedMods.get(`mod:${version}`)!] : [],
    shaders: installedMods.has(`shader:${version}`) ? [installedMods.get(`shader:${version}`)!] : [],
    resourcepacks: installedMods.has(`resourcepack:${version}`) ? [installedMods.get(`resourcepack:${version}`)!] : [],
  })
  // `?skipped`: what lies in `mods/` is for 26.3, and one file there is turned off.
  let skippedMods: SkippedMod[] = typeof location !== 'undefined' && new URLSearchParams(location.search).has('skipped') ? [
    { key: 'a'.repeat(128), name: 'Fabric API', reason: 'version', games: [{ from: '26.4', to: '26.4' }] },
    { key: 'b'.repeat(128), name: "Xaero's Minimap", reason: 'needs', games: [], needs: 'Fabric API' },
    { key: 'c'.repeat(128), name: 'Architectury', reason: 'version', games: [{ from: '26.4', to: null }] },
    { key: 'd'.repeat(128), name: 'Castle Blocks', reason: 'off', games: [] },
  ] : []
  // `?move=first|news|fails`: another version has mods. `news` — one of them has just come out, `fails` — there is no network.
  let move = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('move')
  const movingMods = (states: MovingMod['state'][]): MovingMod[] => ['Sodium', 'Sodium Extra', 'Iris Shaders', "Xaero's Minimap", 'Fabric API', 'Mod Menu'].map((title, i) => ({ id: `Move${i}`, title, icon: null, enabled: i !== 3, state: states[i] ?? 'later' }))
  const movePlan = (from = '26.2'): ModMove => ({ from, sources: ['26.2', '26.1'], items: movingMods(from === '26.2' ? ['ready', 'ready', 'ready', 'ready', 'ready'] : []), needs: from === '26.2' ? ['Cloth Config'] : [], shaders: from === '26.2' ? ['Complementary Shaders'] : [] })
  let stopMove: () => void = () => undefined
  const bridge: LauncherBridge = {
    app: { info: async () => ok({ version: '0.1.0', platform: 'darwin', arch: 'arm64', totalMemoryMb }) },
    mods: {
      search: async ({ kind, query }) => {
        if (new URLSearchParams(location.search).get('catalog') === 'offline') return fail('NETWORK_OFFLINE')
        return ok({ items: samplesOf(kind).filter(({ title }) => title.toLowerCase().includes(query.toLowerCase())), next: null })
      },
      translations: async () => ok([]),
      details: async ({ id, kind, version }) => {
        const sample = samplesOf(kind).find((mod) => mod.id === id) ?? samplesOf(kind)[0]!
        return ok({
          body: sample.description, categories: [], gallery: [], downloads: sample.downloads,
          supportedVersions: [version], compatible: true, url: `https://modrinth.com/${kind}/${id}`,
        })
      },
      list: async (version) => ok(modList(version)),
      change: async ({ kind, version, id, action }) => {
        const plugin = samplePlugins.find((one) => one.id === id), sample = plugin ? { id, title: plugin.name, description: plugin.summary, icon: null, downloads: 0 } : sampleMods[kind]
        if (action === 'remove') installedMods.delete(`${kind}:${version}`)
        else if (action === 'pin' || action === 'unpin') installedMods.set(`${kind}:${version}`, { ...installedMods.get(`${kind}:${version}`)!, pinned: action === 'pin' })
        else installedMods.set(`${kind}:${version}`, { ...(plugin || kind !== 'mod' ? {} : { pinned: false }), ...sample, version: plugin?.versions[0]!.version ?? '0.8.15', enabled: action !== 'disable' })
        return ok(modList(version))
      },
      skipped: async () => ok(skippedMods),
      turnOn: async (_version, key) => ok(skippedMods = skippedMods.filter((mod) => mod.key !== key)),
      turnOffBroken: async () => {
        if (game.kind !== 'error' || game.error.code !== 'MOD_FAILED') return fail('INVALID_INPUT')
        skippedMods = [...skippedMods, { key: 'e'.repeat(128), name: String(game.error.params?.['name']), reason: 'off', games: [] }]
        install = 'installed'
        return dispatch({ type: 'CHECK' })
      },
      restorePrevious: async () => {
        if (game.kind !== 'error' || game.error.code !== 'UPDATE_FAILED') return fail('INVALID_INPUT')
        install = 'installed'
        return dispatch({ type: 'CHECK' })
      },
      moveOffer: async () => ok(move === null ? null : { from: '26.2', first: move !== 'news', ready: move === 'moved' || move === 'hidden' ? [] : move === 'news' ? ['Mod Menu'] : ['Sodium', 'Iris Shaders'] }),
      movePlan: async (_version, from) => {
        await new Promise((resolve) => setTimeout(resolve, 300))
        return move === 'fails' ? fail('NETWORK_OFFLINE') : ok(movePlan(from))
      },
      move: async (version, from) => {
        if (await new Promise((resolve) => { stopMove = () => resolve(true); setTimeout(() => resolve(false), 1500) })) return fail('CANCELLED')
        move = 'moved'
        installedMods.set(`mod:${version}`, { ...sampleMods.mod, version: '0.9.4', enabled: true, pinned: false })
        return ok({ ...movePlan(from), items: movingMods(['moved', 'moved', 'clash', 'moved', 'moved']) })
      },
      stopMove: async () => { stopMove(); return ok(undefined) },
      hideMove: async () => { move = 'hidden'; return ok(undefined) },
    },
    plugins: { list: async () => ok(new URLSearchParams(location.search).has('plugins') ? samplePlugins : null) },
    configs: createFakeConfigs(),
    settings: {
      get: async () => ok(settings),
      resourcePacks: async () => ok([
        { id: 'workshop', name: WORKSHOP_PACK_NAME },
        ...(session.accounts?.some((account) => account.id === session.activeAccountId && !account.needsLogin)
          ? [{ id: 'set:music' as const, name: 'Пластинки и картины' }, { id: 'set:build' as const, name: 'Для строителей' }]
          : []),
      ]),
      update: async (patch) => {
        const payload = ipcPayloadSchemas['settings:update'].safeParse(patch)
        if (!payload.success) return invalidSettings(payload.error.issues[0], 'settings:update')
        const next = machineSchema.safeParse(applySettingsPatch(settings, payload.data))
        if (!next.success) return invalidSettings(next.error.issues[0], 'settings')
        if (payload.data.gameDir?.endsWith('/.minecraft')) return fail('GAME_DIR_FORBIDDEN')
        const versionChanged = next.data.selectedVersion !== settings.selectedVersion
        const folderChanged = next.data.gameDir !== settings.gameDir
        const javaChanged = JSON.stringify(next.data.java) !== JSON.stringify(settings.java)
        const nicknameChanged = next.data.profile.username !== settings.profile.username
        settings = next.data
        if (nicknameChanged) {
          session = {
            nickname: settings.profile.username || null,
            uuid: settings.profile.username ? '336edf2f-5440-3042-a4c9-f112227e3de9' : null,
          }
          sessions.emit(session)
        }
        if (versionChanged || folderChanged) install = 'missing'
        if (versionChanged || folderChanged || javaChanged) dispatch({ type: 'CHECK' })
        return ok(settings)
      },
    },
    session: {
      get: async () => ok(session),
      setNickname,
      selectAccount: async (id) => {
        selectAccount(id)
        return ok(undefined)
      },
      signIn: async () => fail('ACCOUNT_LOGIN_FAILED'),
      cancelSignIn: async () => ok(undefined),
      signOut: async (id) => {
        session = { ...session, accounts: session.accounts?.filter((item) => item.id !== id) ?? [] }
        selectAccount(null)
        return ok(undefined)
      },
      recheck: async () => ok(session),
      openProfile: async () => ok(undefined),
    },
    versions: {
      list: async (options): Promise<IpcResult<VersionList>> => {
        const payload = ipcPayloadSchemas['versions:list'].safeParse(options)
        if (!payload.success) return fail('INVALID_INPUT')
        if (manifest === 'unavailable') return fail('MANIFEST_UNAVAILABLE')
        function status(id: string) {
          return game.kind === 'idle' && settings.selectedVersion === id ? game.install : 'unknown'
        }
        return ok({
          items: [
            { id: '26.3', supported: true, releaseTime: '2026-12-01', install: status('26.3') },
            { id: '1.21.1', supported: true, releaseTime: '2024-08-08', install: status('1.21.1') },
            ...(payload.data.includeUnverified
              ? [{ id: '1.21.2', supported: false, releaseTime: '2024-10-22', install: status('1.21.2') }]
              : []),
          ],
          source: manifest,
          fetchedAt: Date.now(),
        })
      },
    },
    playtime: { intervals: async () => ({ ok: true, value: [] }) },
    game: {
      state: async () => ok(game),
      refresh: async () => dispatch({ type: 'CHECK' }),
      primary: async () => primary(),
      install: async () => dispatch({ type: 'INSTALL' }),
      cancel: async () => {
        if (game.kind === 'installing') {
          install = 'partial'
          return dispatch({ type: 'CANCEL' })
        }
        return ok(undefined)
      },
      stop: async () => dispatch({ type: 'STOP' }),
      retry: async () => dispatch({ type: 'RETRY' }),
      playServer: async (serverId) => {
        if (!serverState.servers.some((server) => server.id === serverId)) return fail('INVALID_INPUT')
        return primary()
      },
    },
    world: {
      takeLink: async () => ok(null),
      play: async () => primary(),
    },
    join: {
      takeLink: async () => ok(null),
      play: async () => ok(undefined),
    },
    servers: {
      state: async () => ok(serverState),
      cancelWake: async () => {
        setServers({ ...serverState, join: undefined })
        return ok(undefined)
      },
      refresh: async () => {
        setServers({ ...serverState, loading: true })
        await new Promise((resolve) => setTimeout(resolve, 600))
        setServers({ ...serverState, loading: false })
        return ok(serverState)
      },
      refreshStatuses: async () => ok(undefined),
      players: async () => ok({ survival: ['Alex_99', 'Steve', 'RedstoneCat'] }),
    },
    wardrobe: {
      list: async (accountId, kind) => {
        await new Promise((resolve) => setTimeout(resolve, 300))
        const failure = wardrobeFailure()
        if (failure) return failure
        const items = wardrobe.mode === 'empty' ? [] : kind === 'skins' ? wardrobe.skins : wardrobe.capes
        return ok({ accountId, kind, hasProfile: wardrobe.mode !== 'noProfile', activeId: wardrobe.mode === 'empty' ? null : wardrobe.active[kind], items, nextCursor: null } as never)
      },
      texture: async (accountId, kind, id, revision) => {
        const skin = id === wardrobe.skins[1]?.id ? previewSkin : defaultSkin
        return ok({ accountId, kind, id, revision, width: 64, height: kind === 'skins' ? 64 : 32, dataUrl: kind === 'skins' ? skin : previewCape })
      },
      select: async (accountId, kind, id) => {
        await new Promise((resolve) => setTimeout(resolve, 400))
        wardrobe.active[kind] = id
        return ok({ accountId, kind, outcome: 'applied', state: { hasProfile: true, activeId: id } })
      },
    },
    java: {
      detect: async () => ok(missingJava ? [] : [java]),
      validate: async (path) => {
        if (!ipcPayloadSchemas['java:validate'].safeParse({ path }).success) return fail('INVALID_INPUT')
        return path.includes('jdk-17')
          ? fail('JAVA_WRONG_VERSION', { required: 21, found: 17 })
          : ok({ ...java, path })
      },
    },
    dialog: { pickJava: async () => ok(java.path), pickGameDir: async () => ok(gameDir + '-test') },
    shell: { openGameDir: async () => ok(undefined), openLogsDir: async () => ok(undefined) },
    screenshots: {
      list: async () => ok([]),
      image: async () => fail('SCREENSHOT_MISSING'),
      copy: async () => fail('SCREENSHOT_MISSING'),
      shareTelegram: async () => ok('unavailable'),
      reveal: async () => fail('SCREENSHOT_MISSING'),
      trash: async () => fail('SCREENSHOT_MISSING'),
      openFolder: async () => ok(undefined),
    },
    diag: {
      collect: async () => ok([...launcherLog, ...gameLog].join('\n')),
      recentLog: async (request) => {
        const payload = ipcPayloadSchemas['diag:recentLog'].safeParse(request)
        if (!payload.success) return fail('INVALID_INPUT')
        const { lines, source } = payload.data
        return ok((source === 'launcher' ? launcherLog : gameLog).slice(-lines))
      },
    },
    update: {
      state: async () => ok(update),
      check: async () => {
        setUpdate({ kind: 'checking' })
        setTimeout(() => setUpdate({ kind: 'idle' }), 600)
        return ok(undefined)
      },
      apply: async () => ok(undefined),
      whatsNew: async () => ok(null),
      dismissWhatsNew: async () => ok(undefined),
    },
    friends: fakeFriends.friends,
    external: fakeExternal.external,
    missingMods: {
      state: async () => ok(missingMods),
      install: async () => {
        for (const progress of [0.2, 0.6, 1]) {
          setMissingMods({ mods: missingMods!.mods, status: 'installing', progress })
          await new Promise((resolve) => setTimeout(resolve, 400))
        }
        setMissingMods({ mods: missingMods!.mods, status: 'installed' })
        return ok(undefined)
      },
      dismiss: async () => {
        setMissingMods(null)
        return ok(undefined)
      },
    },
    on: {
      missingMods: (cb) => {
        missingListeners.add(cb)
        return () => missingListeners.delete(cb)
      },
      resume: () => () => undefined,
      externalState: fakeExternal.subscribe,
      friendsState: fakeFriends.subscribe,
      friendsOpen: () => () => undefined,
      gameState: states.subscribe,
      sessionChanged: sessions.subscribe,
      gameLog: logs.subscribe,
      updateState: updates.subscribe,
      serversState: serverEvents.subscribe,
      worldLink: () => () => undefined,
      joinLink: () => () => undefined,
    },
  }

  function scenario(name: string) {
    clearTimeout(timer)
    manifest = name === 'offline' ? 'cache' : name === 'unavailable' ? 'unavailable' : 'network'
    missingJava = name === 'java-missing'
    switch (name) {
      case 'offline':
      case 'installed':
        setGame({ kind: 'idle', install: 'installed' })
        break
      case 'java-missing':
      case 'partial':
        setGame({ kind: 'idle', install: 'partial' })
        break
      case 'checking':
        setGame({ kind: 'checking', thenPlay: false, verify: false })
        break
      case 'installing':
        setGame({
          ...sampleProgress,
          kind: 'installing',
          thenPlay: true,
          doneBytes: Math.round(sampleProgress.totalBytes * 0.47),
        })
        break
      case 'indeterminate':
        setGame({ ...sampleProgress, kind: 'installing', thenPlay: true, totalBytes: null, totalFiles: null })
        break
      case 'launching':
        setGame({ kind: 'launching' })
        break
      case 'running':
        gameLog = sampleGameLog(session.nickname)
        setGame({ kind: 'running', pid: 4321, startedAt: Date.now() - 12 * 60_000 })
        break
      case 'stopping':
        setGame({ kind: 'stopping' })
        break
      case 'unavailable':
        setGame({ kind: 'error', error: publicError('MANIFEST_UNAVAILABLE'), retry: 'check' })
        break
      default:
        if ((ERROR_CODES as readonly string[]).includes(name)) {
          setGame({ kind: 'idle', install: 'partial' })
          setGame({
            kind: 'error',
            error: publicError(name as ErrorCode, {
              required: 21,
              found: 17,
              arch: 'arm64',
              code: 1,
              name: 'Castle Blocks',
              field: 'Память',
              reason: 'Слишком большой объём',
            }),
            retry: name === 'GAME_CRASHED' || name === 'MOD_FAILED' || name === 'UPDATE_FAILED' ? 'play' : 'install',
          })
        } else {
          setGame({ kind: 'idle', install: 'missing' })
        }
    }
  }

  function toggleNickname() {
    if (session.nickname) {
      session = { nickname: null, uuid: null }
      settings = applySettingsPatch(settings, { profile: { username: '' } })
      sessions.emit(session)
    } else {
      void setNickname('Steve')
    }
  }

  function selectAccount(id: string | null) {
    const active = session.accounts?.find((item) => item.id === id)
    const nickname = active ? active.nickname : settings.profile.username || null
    session = { ...session, activeAccountId: id, nickname, uuid: nickname ? previewUuid : null }
    sessions.emit(session)
  }

  function setAccounts(accounts: WorldAccount[], selected: string | null) {
    session = { ...session, accounts }
    selectAccount(selected)
  }

  return { bridge, scenario, toggleNickname, setUpdate, setServers, setAccounts, wardrobe }
}

export function startPreview(refreshVersions: () => void) {
  const fake = createFakeBridge()
  const query = new URLSearchParams(location.search)
  const notesVersion = '0.15.1'
  const notes = parseReleaseNotes(changelog).filter(({ version }) => ['0.14.0', '0.15.0', notesVersion].includes(version))
  if (query.get('platform') === 'windows') {
    fake.bridge.app.info = async () => ok({ version: '0.1.0', platform: 'win32', arch: 'x64', totalMemoryMb: 16_384 })
  }
  if (query.get('whatsNew') === 'skipped') {
    fake.bridge.update.whatsNew = async () => ok({ version: notesVersion, notes })
  }
  fake.scenario(query.get('state') ?? __MCWL_FAKE_ERROR__)
  const tab = query.get('tab')
  if (tab === 'local' || tab === 'external') void fake.bridge.settings.update({ serversTab: tab })
  if (query.get('nickname') === 'empty') fake.toggleNickname()
  const accounts = query.get('accounts')
  if (accounts !== null) {
    fake.setAccounts([
      { id: 'preview-alex', displayName: 'Алекс', nickname: accounts === 'no-nick' ? null : 'Alex_99', avatarUrl: null, needsLogin: false },
      { id: 'preview-cat', displayName: 'Саша', nickname: 'RedstoneCat', avatarUrl: null, needsLogin: accounts === 'reauth' },
    ], accounts === 'offline' ? null : accounts === 'reauth' ? 'preview-cat' : 'preview-alex')
  }
  const wardrobeMode = query.get('wardrobe')
  if (wardrobeMode === 'empty' || wardrobeMode === 'error' || wardrobeMode === 'noProfile') fake.wardrobe.mode = wardrobeMode
  // Hold naturally brief states only when visual review asks for them.
  if (query.get('state') === 'boot') {
    const read = fake.bridge.game.state
    fake.bridge.game.state = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10_000))
      return read()
    }
  }
  if (query.has('slowNickname')) {
    const save = fake.bridge.session.setNickname
    fake.bridge.session.setNickname = async (value) => {
      await new Promise((resolve) => setTimeout(resolve, 5_000))
      return save(value)
    }
  }

  const panel = document.createElement('details')
  panel.className =
    'fixed top-3 right-32 z-40 rounded-sm border border-border bg-panel-2 px-2 py-1 text-[13px] text-text'
  const summary = document.createElement('summary')
  summary.textContent = 'FAKE BRIDGE'
  const select = document.createElement('select')
  select.className = 'm-1 block bg-code-bg p-2'
  select.setAttribute('aria-label', 'Тестовое состояние')
  for (const [value, label] of [
    ['missing', 'Не установлена'],
    ['partial', 'Частично установлена'],
    ['java-missing', 'Игра установлена, нужна Java'],
    ['installed', 'Установлена'],
    ['checking', 'Проверяем'],
    ['installing', 'Скачиваем (47 %)'],
    ['indeterminate', 'Скачиваем без оценки'],
    ['launching', 'Запускаем'],
    ['running', 'Игра запущена'],
    ['stopping', 'Останавливаем'],
    ['offline', 'Нет интернета (кэш)'],
    ['unavailable', 'Нет интернета (нет кэша)'],
    ...ERROR_CODES.map((code) => [code, code]),
  ] as const) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = label
    select.append(option)
  }
  select.value = query.get('state') ?? (__MCWL_FAKE_ERROR__ || 'missing')
  select.onchange = () => {
    fake.scenario(select.value)
    refreshVersions()
  }
  const updateSelect = document.createElement('select')
  updateSelect.className = 'm-1 block bg-code-bg p-2'
  updateSelect.setAttribute('aria-label', 'Состояние обновления')
  const updateStates: Record<string, UpdateState> = {
    idle: { kind: 'idle' },
    checking: { kind: 'checking' },
    downloading: { kind: 'downloading', version: '0.2.1', percent: 47 },
    ready: { kind: 'ready', version: '0.2.1', canApplyNow: true },
    'ready-with-notes': { kind: 'ready', version: notesVersion, canApplyNow: true, notes },
    'ready-busy': { kind: 'ready', version: '0.2.1', canApplyNow: false },
    manual: { kind: 'manual', version: '0.2.1', url: 'https://mc-world.egorka.fun/launcher' },
    error: { kind: 'error', code: 'UPDATE_APPLY_FAILED' },
  }
  for (const [value, label] of [
    ['idle', 'Обновление: нет'],
    ['checking', 'Обновление: проверяем'],
    ['downloading', 'Обновление: скачиваем (47 %)'],
    ['ready', 'Обновление: готово'],
    ['ready-with-notes', 'Обновление: готово, с изменениями'],
    ['ready-busy', 'Обновление: готово, занято'],
    ['manual', 'Обновление: скачать с сайта'],
    ['error', 'Обновление: ошибка'],
  ] as const) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = label
    updateSelect.append(option)
  }
  const initialUpdate = query.get('update') ?? 'idle'
  updateSelect.value = initialUpdate in updateStates ? initialUpdate : 'idle'
  fake.setUpdate(updateStates[updateSelect.value] ?? { kind: 'idle' })
  updateSelect.onchange = () => fake.setUpdate(updateStates[updateSelect.value] ?? { kind: 'idle' })
  const serversSelect = document.createElement('select')
  serversSelect.className = 'm-1 block bg-code-bg p-2'
  serversSelect.setAttribute('aria-label', 'Серверы')
  for (const [value, label] of [
    ['list', 'Серверы: список'],
    ['loading', 'Серверы: загружаем'],
    ['failed', 'Серверы: не загрузились'],
    ['stale', 'Серверы: сохранённый список'],
    ['empty', 'Серверы: пусто'],
  ] as const) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = label
    serversSelect.append(option)
  }
  const initialServers = query.get('servers') ?? 'list'
  serversSelect.value = initialServers in serverScenarios ? initialServers : 'list'
  fake.setServers(serverScenarios[serversSelect.value] ?? serverScenarios['list']!)
  serversSelect.onchange = () => fake.setServers(serverScenarios[serversSelect.value] ?? serverScenarios['list']!)
  const nickname = document.createElement('button')
  nickname.textContent = 'Сбросить / вернуть ник'
  nickname.className = 'ui-button m-1'
  nickname.onclick = fake.toggleNickname
  panel.append(summary, select, updateSelect, serversSelect, nickname)
  document.body.append(panel)
  panel.hidden = query.has('capture')
  return { bridge: fake.bridge, dispose: () => panel.remove() }
}
