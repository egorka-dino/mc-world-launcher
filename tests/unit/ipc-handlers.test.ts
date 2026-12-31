import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FriendsService } from '../../src/core/services/FriendsService'
import { describe, expect, it, vi } from 'vitest'
import { createIpcHandlers, isTrustedSender } from '../../src/main/ipc'
import type { IpcDeps } from '../../src/main/ipc'
import { createBridge } from '../../src/preload/bridge'
import { createLogBatcher, createStatePusher } from '../../src/main/throttle'
import type { Timers } from '../../src/main/throttle'
import { restoreBounds } from '../../src/main/windowPrefs'
import { attachCloseGuard, CLOSE_COPY } from '../../src/main/closeGuard'
import { LauncherError } from '../../src/shared/errors'
import { INVOKE_CHANNELS, PUSH_CHANNELS } from '../../src/shared/ipc'
import type { GameState } from '../../src/shared/lifecycle'
import { FakeDiagnostics, FakeSession, FakeSettings } from '../helpers/fakeServices'
import type { SettingsService, VersionService, JavaService, GameController, ServerService } from '../../src/core/services/types'
import { EMPTY_SERVER_LIST_STATE } from '../../src/shared/servers'
import { EMPTY_EXTERNAL_STATE } from '../../src/shared/externalServers'

function deps(over: Partial<IpcDeps> = {}, applying = false) {
  const gameDir = mkdtempSync(join(tmpdir(), 'mcwl-ipc-'))
  const settings = new FakeSettings()
  settings.value.gameDir = join(gameDir, 'game')
  const spies = {
    settingsUpdate: vi.spyOn(settings as SettingsService, 'update'),
    setNickname: vi.fn(),
    list: vi.fn(async () => ({ items: [{ id: '1.21.1', releaseTime: 't', supported: true, install: 'unknown' as const }, { id: '1.20.4', releaseTime: 't', supported: false, install: 'unknown' as const }], source: 'network' as const, fetchedAt: 1 })),
    validateCustom: vi.fn(async (p: string) => ({ path: p, version: '21', major: 21, arch: 'arm64' as const })),
    primary: vi.fn(async () => undefined),
    recentLog: vi.fn(() => ['l1']),
    openPath: vi.fn(async () => undefined),
    approveJava: vi.fn(),
    updateCheck: vi.fn(async () => undefined),
    updateApply: vi.fn(async () => undefined),
    playOnServer: vi.fn(async (id: string) => void id),
    cancelWake: vi.fn(),
    serversRefresh: vi.fn(async () => ({ ...EMPTY_SERVER_LIST_STATE, source: 'network' as const })),
    serversRefreshStatuses: vi.fn(async () => undefined),
    joinPlay: vi.fn(async () => undefined),
    external: {
      state: vi.fn(() => EMPTY_EXTERNAL_STATE), refresh: vi.fn(async () => EMPTY_EXTERNAL_STATE), add: vi.fn(async () => EMPTY_EXTERNAL_STATE),
      update: vi.fn(async () => EMPTY_EXTERNAL_STATE), remove: vi.fn(async () => EMPTY_EXTERNAL_STATE), play: vi.fn(async () => undefined),
    },
  }
  const session = new FakeSession()
  session.setNickname = (n: string) => { spies.setNickname(n); return { nickname: n, uuid: 'u' } }
  const diagnostics = new FakeDiagnostics()
  diagnostics.recentLog = spies.recentLog as never
  let state: GameState = { kind: 'idle', install: 'installed' }
  const controller = {
    state: () => state, subscribe: () => () => undefined, primary: spies.primary, install: vi.fn(async () => undefined), cancel: vi.fn(),
    stop: vi.fn(async () => undefined), retry: vi.fn(async () => undefined), refresh: vi.fn(async () => undefined),
    playOnServer: spies.playOnServer,
    cancelWake: spies.cancelWake,
  } as unknown as GameController
  const d: IpcDeps = {
    appInfo: { version: '0.1.0', platform: 'darwin', arch: 'arm64', totalMemoryMb: 16384 },
    settings, session, diagnostics, controller,
    playtime: { intervals: () => [] },
    listResourcePacks: async () => [{ id: 'workshop', name: 'Пак Мастерской' }],
    mods: {
      search: async () => ({ items: [], next: null }),
      details: vi.fn(),
      translations: async () => [],
      list: async () => ({ supported: true, items: [], shaders: [], resourcepacks: [] }),
      change: async () => ({ supported: true, items: [], shaders: [], resourcepacks: [] }),
      skipped: async () => [], turnOn: async () => [], turnOffBroken: async () => undefined, restorePrevious: async () => undefined,
      moveOffer: async () => null, movePlan: vi.fn(), move: vi.fn(), stopMove: vi.fn(), hideMove: async () => undefined,
    },
    plugins: { list: async () => null },
    missingMods: { state: () => null, install: vi.fn(), dismiss: vi.fn() } as never,
    configs: { list: async () => [], read: vi.fn(), save: vi.fn(), restore: vi.fn() },
    versions: { list: spies.list, getMeta: vi.fn() } as unknown as VersionService,
    java: { detect: vi.fn(async () => []), validateCustom: spies.validateCustom } as unknown as JavaService,
    servers: { state: () => EMPTY_SERVER_LIST_STATE, refresh: spies.serversRefresh, refreshStatuses: spies.serversRefreshStatuses, find: () => undefined, onChange: () => () => undefined, syncGameDir: async () => undefined, reservedAddresses: () => [] } as ServerService,
    platform: { pickJava: async () => '/x/java', pickGameDir: async () => null, pickAddon: async () => null, openPath: spies.openPath },
    screenshots: {
      list: async () => [],
      image: vi.fn(),
      copy: vi.fn(),
      shareTelegram: vi.fn(),
      reveal: vi.fn(),
      trash: vi.fn(),
      openFolder: vi.fn(),
    },
    update: {
      state: () => ({ kind: 'idle' }),
      check: spies.updateCheck,
      apply: spies.updateApply,
      subscribe: () => () => undefined,
      isApplying: () => applying,
      whatsNew: async () => null,
      dismissWhatsNew: async () => undefined,
    },
    redact: (s) => s.replaceAll('/Users/kid', '~'),
    approveJava: spies.approveJava,
    takeSeedWorldLink: () => null,
    takeJoinLink: () => ({ link: { kind: 'friend', code: 'ABCDEFGH' } }),
    joinLinks: { play: spies.joinPlay },
    friends: { state: () => ({ hosted: null, friends: [] }), serverDir: () => null } as unknown as FriendsService,
    external: spies.external as unknown as IpcDeps['external'],
    ...over,
  }
  return { d, handlers: createIpcHandlers(d), spies, setState: (s: GameState) => (state = s) }
}

describe('IPC handlers: no new game work while an update is handed over', () => {
  it('Play, install and retry are refused once the update is applying; stop and cancel still work', async () => {
    const { handlers, spies } = deps({}, true)
    for (const c of ['game:primary', 'game:install', 'game:retry'] as const) expect(await handlers[c](undefined)).toMatchObject({ ok: false, error: { code: 'CANCELLED' } })
    expect(spies.primary).not.toHaveBeenCalled()
    expect(await handlers['game:stop'](undefined)).toMatchObject({ ok: true })
  })
})

describe('IPC handlers: links to servers', () => {
  it('hands the link over and starts only what a link may name', async () => {
    const { handlers, spies } = deps()
    expect(await handlers['join:takeLink'](undefined)).toEqual({ ok: true, value: { link: { kind: 'friend', code: 'ABCDEFGH' } } })
    for (const bad of [
      { kind: 'external', address: '127.0.0.1:25570' }, { kind: 'external', address: 'play.example.com', version: '1.8.9' }, { kind: 'world', id: '../x' },
      { kind: 'friend', code: 'abc' }, { kind: 'own', id: 'srv' }, null,
    ]) expect(await handlers['join:play'](bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
    expect(spies.joinPlay).not.toHaveBeenCalled()
    expect(await handlers['join:play']({ kind: 'world', id: '1xY5LNIIVCy4zxt7' })).toMatchObject({ ok: true })
    expect(spies.joinPlay).toHaveBeenCalledExactlyOnceWith({ kind: 'world', id: '1xY5LNIIVCy4zxt7' })
  })

  it('starts nothing while an update is handed over', async () => {
    const { handlers, spies } = deps({}, true)
    expect(await handlers['join:play']({ kind: 'friend', code: 'ABCDEFGH' })).toMatchObject({ ok: false, error: { code: 'CANCELLED' } })
    expect(spies.joinPlay).not.toHaveBeenCalled()
  })
})

describe('IPC handlers: wardrobe', () => {
  const account = '336edf2f-5440-3042-a4c9-f112227e3de9'
  const item = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
  it('validates every payload before the wardrobe service sees it and passes the account through', async () => {
    const wardrobe = {
      list: vi.fn(async () => ({ accountId: account })),
      texture: vi.fn(async () => ({ accountId: account })),
      select: vi.fn(async () => ({ accountId: account })),
      authorize: vi.fn(async () => undefined),
    }
    const focus = vi.fn()
    const { handlers } = deps({ wardrobe: wardrobe as never, focusAfterLogin: focus })
    for (const bad of [{ accountId: 'x', kind: 'skins', cursor: null }, { accountId: account, kind: 'hats', cursor: null }, { accountId: account, kind: 'skins' }, { accountId: account, kind: 'skins', cursor: 'c'.repeat(513) }]) {
      expect(await handlers['wardrobe:list'](bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
    }
    expect(await handlers['wardrobe:select']({ accountId: account, kind: 'capes', id: 'nope', previousId: null })).toMatchObject({ ok: false })
    expect(await handlers['wardrobe:texture']({ accountId: account, kind: 'skins', id: item, revision: -1 })).toMatchObject({ ok: false })
    expect(wardrobe.list).not.toHaveBeenCalled()

    expect(await handlers['wardrobe:list']({ accountId: account, kind: 'skins', cursor: 'abc' })).toMatchObject({ ok: true })
    expect(wardrobe.list).toHaveBeenCalledWith(account, 'skins', 'abc')
    await handlers['wardrobe:texture']({ accountId: account, kind: 'capes', id: item, revision: 2 })
    expect(wardrobe.texture).toHaveBeenCalledWith(account, 'capes', item, 2)
    await handlers['wardrobe:select']({ accountId: account, kind: 'capes', id: null, previousId: item })
    expect(wardrobe.select).toHaveBeenCalledWith(account, 'capes', null, item)
  })

  it('reports a public error when accounts are unavailable', async () => {
    const { handlers } = deps()
    expect(await handlers['wardrobe:list']({ accountId: account, kind: 'skins', cursor: null })).toMatchObject({ ok: false, error: { code: 'ACCOUNT_STORAGE_FAILED' } })
  })
})

describe('IPC handlers: third-party servers', () => {
  it('passes only checked addresses, names and versions to the service', async () => {
    const { handlers, spies } = deps()
    const address = 'play.example.com:25570'
    for (const bad of [undefined, {}, { address: '' }, { address: '-x' }, { address: 'a b' }, { address: 'PLAY.example.com' }, { address: 'play.example.com:25565' }, { address: 'http://a' }, { address, extra: 1 }]) {
      expect(await handlers['external:play'](bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
      expect(await handlers['external:remove'](bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
    }
    for (const bad of [{ address, name: '', version: null }, { address, name: 'A', version: '../26.3' }, { address, name: 'A' }]) {
      expect(await handlers['external:update'](bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
    }
    expect(spies.external.play).not.toHaveBeenCalled()
    expect(spies.external.update).not.toHaveBeenCalled()
    expect(await handlers['external:play']({ address })).toEqual({ ok: true, value: undefined })
    expect(spies.external.play).toHaveBeenCalledWith(address)
    await handlers['external:update']({ address, name: ' \u00a7aМой\u0007 ', version: '1.21.1' })
    expect(spies.external.update).toHaveBeenCalledWith(address, 'Мой', '1.21.1')
    await handlers['external:refresh']({ force: true })
    expect(spies.external.refresh).toHaveBeenCalledWith(true)
  })

  it('starts nothing while an update is handed over', async () => {
    const { handlers, spies } = deps({}, true)
    expect(await handlers['external:play']({ address: 'a.example' })).toMatchObject({ ok: false, error: { code: 'CANCELLED' } })
    expect(spies.external.play).not.toHaveBeenCalled()
  })
})

describe('IPC handlers: MC-World servers', () => {
  it('game:playServer validates the id and starts the server launch; servers:* read and refresh the list', async () => {
    const { handlers, spies } = deps()
    for (const bad of [undefined, {}, { serverId: '' }, { serverId: 1 }, { serverId: 'x'.repeat(129) }, { serverId: 'a', extra: 1 }]) {
      expect(await handlers['game:playServer'](bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
    }
    expect(spies.playOnServer).not.toHaveBeenCalled()
    expect(await handlers['game:playServer']({ serverId: 'srv-1' })).toEqual({ ok: true, value: undefined })
    expect(spies.playOnServer).toHaveBeenCalledWith('srv-1')
    expect(await handlers['servers:state'](undefined)).toEqual({ ok: true, value: EMPTY_SERVER_LIST_STATE })
    expect(await handlers['servers:refresh'](undefined)).toMatchObject({ ok: true, value: { source: 'network' } })
    expect(await handlers['servers:refreshStatuses'](undefined)).toEqual({ ok: true, value: undefined })
    expect(spies.serversRefreshStatuses).toHaveBeenCalledOnce()
  })

  it('game:playServer is refused while an update is handed over', async () => {
    const { handlers, spies } = deps({}, true)
    expect(await handlers['game:playServer']({ serverId: 'srv-1' })).toMatchObject({ ok: false, error: { code: 'CANCELLED' } })
    expect(spies.playOnServer).not.toHaveBeenCalled()
  })
})

describe('IPC handlers: validation happens before any service is called', () => {
  it('settings:update with bad payloads → SETTINGS_INVALID, service not called', async () => {
    const { handlers, spies } = deps()
    for (const bad of [{ memoryMb: -1 }, { memoryMb: '4096' }, { nope: 1 }, { java: { mode: 'custom', path: 'rel' } }, null, 'x']) {
      const r = await handlers['settings:update'](bad)
      expect(r).toMatchObject({ ok: false, error: { code: 'SETTINGS_INVALID' } })
    }
    expect(spies.settingsUpdate).not.toHaveBeenCalled()
  })

  it('settings:update reports the failing field', async () => {
    const { handlers } = deps()
    expect(await handlers['settings:update']({ memoryMb: -1 })).toMatchObject({ error: { params: { field: 'memoryMb' } } })
  })

  it.each([
    ['session:setNickname', { nickname: 'ab' }],
    ['session:setNickname', { nickname: 'Игорь' }],
    ['session:setNickname', {}],
    ['versions:list', { includeUnverified: 'yes' }],
    ['versions:list', undefined],
    ['java:validate', { path: 'java' }],
    ['java:validate', { path: '/' + 'a'.repeat(2000) }],
    ['diag:recentLog', { lines: 0 }],
    ['diag:recentLog', { lines: 99999 }],
    ['diag:recentLog', { lines: 5, source: 'x' }],
  ] as const)('%s %j → INVALID_INPUT without calling the service', async (channel, payload) => {
    const { handlers, spies } = deps()
    expect(await handlers[channel](payload)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
    expect(spies.setNickname).not.toHaveBeenCalled()
    expect(spies.list).not.toHaveBeenCalled()
    expect(spies.validateCustom).not.toHaveBeenCalled()
    expect(spies.recentLog).not.toHaveBeenCalled()
  })

  it('does not echo home paths in validation details', async () => {
    const { handlers } = deps()
    const r = await handlers['java:validate']({ path: 'relative' })
    expect(JSON.stringify(r)).not.toContain('/Users/kid')
  })
})

describe('IPC handlers: happy paths and error mapping', () => {
  it('every invoke channel has a handler', () => {
    expect(Object.keys(deps().handlers).sort()).toEqual([...INVOKE_CHANNELS].sort())
  })

  it('settings, session, app info', async () => {
    const { handlers, spies } = deps()
    expect(await handlers['app:info'](undefined)).toEqual({ ok: true, value: expect.objectContaining({ version: '0.1.0' }) })
    expect(await handlers['settings:update']({ memoryMb: 3072 })).toMatchObject({ ok: true })
    expect(spies.settingsUpdate).toHaveBeenCalledWith({ memoryMb: 3072 })
    expect(await handlers['session:setNickname']({ nickname: 'Steve' })).toEqual({ ok: true, value: { nickname: 'Steve', uuid: 'u' } })
    expect(spies.setNickname).toHaveBeenCalledWith('Steve')
  })

  it('service errors become { ok: false, error } with the mapped code and redacted details', async () => {
    const { handlers, d } = deps()
    d.settings.update = () => { throw new LauncherError('GAME_DIR_FORBIDDEN', { details: 'bad /Users/kid/x' }) }
    const r = await createIpcHandlers(d)['settings:update']({ gameDir: '/Users/kid/Library/Application Support/minecraft' })
    expect(r).toMatchObject({ ok: false, error: { code: 'GAME_DIR_FORBIDDEN', details: 'bad ~/x' } })
    d.java.validateCustom = async () => { throw Object.assign(new Error('boom'), { code: 'EACCES' }) }
    expect(await createIpcHandlers(d)['java:validate']({ path: '/x/java' })).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    expect(handlers).toBeTruthy()
  })

  it('versions:list fills in the install status of the selected version from the controller', async () => {
    const { handlers, setState } = deps()
    const r = (await handlers['versions:list']({ includeUnverified: true })) as { value: { items: { id: string; install: string }[] } }
    expect(r.value.items.map((i) => [i.id, i.install])).toEqual([['1.21.1', 'installed'], ['1.20.4', 'unknown']])
    setState({ kind: 'installing', thenPlay: true, step: 'game', phase: 'assets', doneBytes: 0, totalBytes: null, doneFiles: 0, totalFiles: null })
    const r2 = (await handlers['versions:list']({ includeUnverified: true })) as { value: { items: { install: string }[] } }
    expect(r2.value.items[0]?.install).toBe('unknown')
  })

  it('game controls call the controller; a rejection becomes ALREADY_RUNNING', async () => {
    const { handlers, spies, d } = deps()
    expect(await handlers['game:primary'](undefined)).toEqual({ ok: true, value: undefined })
    expect(spies.primary).toHaveBeenCalledTimes(1)
    spies.primary.mockRejectedValueOnce(new LauncherError('ALREADY_RUNNING'))
    expect(await handlers['game:primary'](undefined)).toMatchObject({ ok: false, error: { code: 'ALREADY_RUNNING' } })
    await handlers['game:cancel'](undefined); await handlers['game:stop'](undefined); await handlers['game:retry'](undefined); await handlers['game:refresh'](undefined)
    expect(d.controller.cancel).toHaveBeenCalled()
    expect(d.controller.stop).toHaveBeenCalled()
  })

  it('diag:recentLog defaults to the game log; diag:collect passes the state', async () => {
    const { handlers, spies } = deps()
    await handlers['diag:recentLog']({ lines: 10 })
    expect(spies.recentLog).toHaveBeenCalledWith('game', 10)
    await handlers['diag:recentLog']({ lines: 10, source: 'launcher' })
    expect(spies.recentLog).toHaveBeenLastCalledWith('launcher', 10)
    expect(await handlers['diag:collect'](undefined)).toEqual({ ok: true, value: 'report' })
  })

  it('opening the game and logs folders creates them first and hands them to the host', async () => {
    const { handlers, spies, d } = deps()
    await handlers['shell:openGameDir'](undefined)
    expect(spies.openPath).toHaveBeenCalledWith(d.settings.get().gameDir)
    expect(existsSync(d.settings.get().gameDir)).toBe(true)
  })

  it('native dialogs return the picked path or null', async () => {
    const { handlers } = deps()
    expect(await handlers['dialog:pickJava'](undefined)).toEqual({ ok: true, value: '/x/java' })
    expect(await handlers['dialog:pickGameDir'](undefined)).toEqual({ ok: true, value: null })
  })
})

describe('trusted senders (review finding 9)', () => {
  const fileUrl = 'file:///Applications/MC%20World%20Launcher.app/Contents/Resources/app.asar/out/renderer/index.html'
  it('development: exactly the dev server origin, no prefix tricks', () => {
    const t = { devUrl: 'http://localhost:5173/', fileUrl }
    expect(isTrustedSender('http://localhost:5173/', t)).toBe(true)
    expect(isTrustedSender('http://localhost:5173/index.html?x=1#y', t)).toBe(true)
    expect(isTrustedSender('http://localhost:5173.evil.example/', t)).toBe(false)
    expect(isTrustedSender('http://localhost:51730/', t)).toBe(false)
    expect(isTrustedSender('https://localhost:5173/', t)).toBe(false)
    expect(isTrustedSender(fileUrl, t)).toBe(false)
    expect(isTrustedSender('file:///tmp/evil.html', t)).toBe(false)
  })
  it('packaged: exactly this app\'s renderer file, never the dev server or any other file named index.html', () => {
    const t = { fileUrl }
    expect(isTrustedSender(fileUrl, t)).toBe(true)
    expect(isTrustedSender(`${fileUrl}?a=1#b`, t)).toBe(true)
    expect(isTrustedSender('file:///tmp/evil/renderer/index.html', t)).toBe(false)
    expect(isTrustedSender('file:///Applications/Other.app/Contents/Resources/app.asar/out/renderer/index.html', t)).toBe(false)
    expect(isTrustedSender('http://localhost:5173/', t)).toBe(false)
    expect(isTrustedSender('https://evil.example/', t)).toBe(false)
    expect(isTrustedSender('', t)).toBe(false)
    expect(isTrustedSender('not a url', t)).toBe(false)
  })
})

describe('custom Java approval and busy settings (review findings 1 and 5)', () => {
  it('only a path returned by the native dialog is approved', async () => {
    const { handlers, spies } = deps()
    expect(await handlers['dialog:pickJava'](undefined)).toEqual({ ok: true, value: '/x/java' })
    expect(spies.approveJava).toHaveBeenCalledTimes(1)
    expect(spies.approveJava).toHaveBeenCalledWith('/x/java')
    expect(await handlers['dialog:pickGameDir'](undefined)).toEqual({ ok: true, value: null })
    expect(spies.approveJava).toHaveBeenCalledTimes(1) // a cancelled dialog or a folder pick approves nothing
  })

  it('a cancelled Java dialog approves nothing', async () => {
    const { d, spies } = deps()
    d.platform.pickJava = async () => null
    await createIpcHandlers(d)['dialog:pickJava'](undefined)
    expect(spies.approveJava).not.toHaveBeenCalled()
  })

  it.each(['gameDir', 'java', 'selectedVersion'])('settings:update of %s is refused while an install or game is busy', async (field) => {
    const { handlers, spies, setState } = deps()
    const patch = field === 'gameDir' ? { gameDir: '/new' } : field === 'java' ? { java: { mode: 'auto' } } : { selectedVersion: '1.20.4' }
    for (const kind of ['installing', 'launching', 'running', 'stopping'] as const) {
      setState(kind === 'installing' ? { kind, thenPlay: false, step: 'game', phase: 'assets', doneBytes: 0, totalBytes: null, doneFiles: 0, totalFiles: null } : kind === 'running' ? { kind, pid: 1, startedAt: 1 } : ({ kind } as GameState))
      expect(await handlers['settings:update'](patch)).toMatchObject({ ok: false, error: { code: 'SETTINGS_INVALID', params: { field, reason: 'busy' } } })
    }
    expect(spies.settingsUpdate).not.toHaveBeenCalled()
    setState({ kind: 'idle', install: 'installed' })
    expect(await handlers['settings:update'](patch)).toMatchObject({ ok: true })
  })

  it('other settings (memory, window, switches) still change while busy', async () => {
    const { handlers, setState } = deps()
    setState({ kind: 'running', pid: 1, startedAt: 1 })
    expect(await handlers['settings:update']({ memoryMb: 2048 })).toMatchObject({ ok: true })
    expect(await handlers['settings:update']({ showUnverified: true })).toMatchObject({ ok: true })
    expect(await handlers['settings:update']({ resourcePack: 'none' })).toMatchObject({ ok: true })
  })
})

describe('update channels', () => {
  it('update:state returns the service state; check and apply call the service; extra payloads are ignored', async () => {
    const { handlers, spies } = deps()
    expect(await handlers['update:state'](undefined)).toEqual({ ok: true, value: { kind: 'idle' } })
    expect(await handlers['update:check'](undefined)).toMatchObject({ ok: true })
    expect(spies.updateCheck).toHaveBeenCalledTimes(1)
    expect(await handlers['update:apply'](undefined)).toMatchObject({ ok: true })
    expect(spies.updateApply).toHaveBeenCalledTimes(1)
  })

  it('update:apply failures come back as a public error, never a throw', async () => {
    const { handlers, spies } = deps()
    spies.updateApply.mockRejectedValueOnce(new Error('boom at /Users/kid/x'))
    const r = await handlers['update:apply'](undefined)
    expect(r).toMatchObject({ ok: false })
    expect(JSON.stringify(r)).not.toContain('/Users/kid')
  })
})

describe('screenshot IPC', () => {
  it('refuses paths in place of or alongside IDs', async () => {
    const { d, handlers } = deps()
    const id = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
    for (const payload of [{ id: '../secret.png' }, { id, path: '../secret.png' }]) {
      expect(await handlers['screenshots:trash'](payload)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
      expect(await handlers['screenshots:shareTelegram'](payload)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
    }
    expect(await handlers['screenshots:image']({ id, size: 'full', path: '../secret.png' }))
      .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } })
    expect(d.screenshots.trash).not.toHaveBeenCalled()
    expect(d.screenshots.shareTelegram).not.toHaveBeenCalled()
    expect(d.screenshots.image).not.toHaveBeenCalled()
  })
})

describe('preload bridge', () => {
  function fakeIpc() {
    const calls: [string, unknown[]][] = []
    const listeners = new Map<string, Set<(e: unknown, v: never) => void>>()
    return {
      calls, listeners,
      ipc: {
        invoke: async (c: string, ...a: unknown[]) => { calls.push([c, a]); return { ok: true, value: null } },
        on: (c: string, l: (e: unknown, v: never) => void) => { (listeners.get(c) ?? listeners.set(c, new Set()).get(c)!).add(l) },
        removeListener: (c: string, l: (e: unknown, v: never) => void) => void listeners.get(c)?.delete(l),
      },
    }
  }
  async function exerciseAll(b: ReturnType<typeof createBridge>) {
    await b.app.info(); await b.settings.get(); await b.settings.resourcePacks(); await b.settings.update({ memoryMb: 1 })
    await b.session.get(); await b.session.setNickname('Steve')
    await b.session.selectAccount(null); await b.session.signIn(null); await b.session.cancelSignIn()
    await b.session.signOut('336edf2f-5440-3042-a4c9-f112227e3de9'); await b.session.recheck(); await b.session.openProfile()
    await b.versions.list({ includeUnverified: false }); await b.join.takeLink(); await b.join.play({ kind: 'external', address: 'play.example.com' }); await b.game.state(); await b.game.primary(); await b.game.install(); await b.game.cancel()
    await b.mods.search({ kind: 'mod', version: '26.3', query: 'Sodium', offset: 0 })
    await b.mods.details({ kind: 'mod', version: '26.3', id: 'AANobbMI' })
    await b.mods.translations({ field: 'summary', items: [{ id: 'AANobbMI', text: 'Performance mod' }] })
    await b.mods.list('26.3')
    await b.mods.change({ kind: 'mod', version: '26.3', id: 'AANobbMI', action: 'install' })
    const settings = { kind: 'server', id: 'srv-1' } as const
    await b.plugins.list('server-mod', '26.3')
    await b.configs.list(settings); await b.configs.read(settings, 'config/a.yml'); await b.configs.save(settings, 'config/a.yml', 'r', 'a: 1', false); await b.configs.restore(settings, 'config/a.yml', 'r')
    await b.playtime.intervals({ start: 0, end: 100 })
    await b.game.stop(); await b.game.retry(); await b.game.refresh(); await b.java.detect(); await b.java.validate('/x'); await b.dialog.pickJava()
    await b.dialog.pickGameDir(); await b.shell.openGameDir(); await b.shell.openLogsDir(); await b.diag.collect(); await b.diag.recentLog({ lines: 5 })
    await b.update.state(); await b.update.check(); await b.update.apply()
    await b.update.whatsNew(); await b.update.dismissWhatsNew()
    await b.game.playServer('srv-1'); await b.servers.state(); await b.servers.refresh(); await b.servers.refreshStatuses()
    await b.world.takeLink(); await b.world.play({ seed: '-9223372036854775808', version: '26.3' })
    await b.servers.cancelWake(); await b.servers.players('336edf2f-5440-3042-a4c9-f112227e3de9')
    const account = '336edf2f-5440-3042-a4c9-f112227e3de9'
    const item = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
    await b.wardrobe.list(account, 'skins', null); await b.wardrobe.texture(account, 'capes', item, 3)
    await b.wardrobe.select(account, 'capes', null, item)
    await b.screenshots.list(); await b.screenshots.image(item, 'thumbnail'); await b.screenshots.openFolder()
    await b.screenshots.copy(item); await b.screenshots.reveal(item); await b.screenshots.trash(item)
    await b.screenshots.shareTelegram(item)
    const cfg = { version: '26.3', type: 'vanilla', gameMode: 'survival', difficulty: 'normal', pvp: true, maxPlayers: 8 } as const
    await b.friends.state(); await b.friends.create('Мир', cfg, true); await b.friends.update('srv', cfg)
    await b.friends.restart('srv-1')
    await b.friends.addons('srv-1')
    await b.friends.addonChange('srv-1', { action: 'install', project: 'fALzjamp' })
    await b.friends.addonFile('srv-1'); await b.friends.addonFileAnyway('srv-1')
    await b.friends.addonUpdates('srv-1'); await b.friends.renewAddons('srv-1'); await b.friends.restoreCopy('srv-1')
    await b.mods.skipped('26.4'); await b.mods.turnOn('26.4', 'a'.repeat(128)); await b.mods.turnOffBroken(); await b.mods.restorePrevious()
    await b.mods.moveOffer('26.4'); await b.mods.movePlan('26.4'); await b.mods.move('26.4', '26.3'); await b.mods.stopMove(); await b.mods.hideMove('26.4')
    await b.friends.start('srv'); await b.friends.stop('srv'); await b.friends.remove('srv'); await b.friends.site('srv', true); await b.friends.operator('srv', 'Alex', true); await b.friends.playOwn('srv'); await b.friends.serverLog('srv')
    await b.friends.openServerDir('srv'); await b.friends.add('P9MXR4TA'); await b.friends.forget('P9MXR4TA'); await b.friends.refresh()
    await b.friends.connect('P9MXR4TA'); await b.friends.play('P9MXR4TA'); await b.friends.disconnect('P9MXR4TA')
    await b.missingMods.state(); await b.missingMods.install(); await b.missingMods.dismiss()
    await b.external.state(); await b.external.refresh(true); await b.external.add('play.example.com'); await b.external.play('play.example.com')
    await b.external.update('play.example.com', 'Мой', null); await b.external.remove('play.example.com')
  }

  it('uses exactly the contract channels, with the right payload shapes', async () => {
    const { ipc, calls } = fakeIpc()
    await exerciseAll(createBridge(ipc))
    expect(calls.map(([c]) => c).sort()).toEqual([...INVOKE_CHANNELS].sort())
    const payload = Object.fromEntries(calls.map(([c, a]) => [c, a[0]]))
    expect(payload['session:setNickname']).toEqual({ nickname: 'Steve' })
    expect(payload['plugins:list']).toEqual({ kind: 'server-mod', version: '26.3' })
    expect(payload['configs:save']).toEqual({ target: { kind: 'server', id: 'srv-1' }, path: 'config/a.yml', revision: 'r', text: 'a: 1', force: false })
    expect(payload['java:validate']).toEqual({ path: '/x' })
    expect(payload['screenshots:image']).toEqual({ id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', size: 'thumbnail' })
    expect(payload['versions:list']).toEqual({ includeUnverified: false })
    expect(payload['diag:recentLog']).toEqual({ lines: 5 })
    expect(payload['game:playServer']).toEqual({ serverId: 'srv-1' })
    expect(payload['game:primary']).toBeUndefined()
    expect(payload['friends:create']).toEqual({ name: 'Мир', config: expect.objectContaining({ version: '26.3' }), acceptEula: true })
    expect(payload['friends:play']).toEqual({ code: 'P9MXR4TA', without: [] })
    expect(payload['wardrobe:list']).toEqual({ accountId: '336edf2f-5440-3042-a4c9-f112227e3de9', kind: 'skins', cursor: null })
    expect(payload['wardrobe:texture']).toEqual({ accountId: '336edf2f-5440-3042-a4c9-f112227e3de9', kind: 'capes', id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', revision: 3 })
    expect(payload['wardrobe:select']).toEqual({ accountId: '336edf2f-5440-3042-a4c9-f112227e3de9', kind: 'capes', id: null, previousId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' })
  })

  it('exposes only the bridge namespaces and no ipcRenderer', () => {
    const b = createBridge(fakeIpc().ipc)
    expect(Object.keys(b).sort()).toEqual(['app', 'configs', 'diag', 'dialog', 'external', 'friends', 'game', 'java', 'join', 'missingMods', 'mods', 'on', 'playtime', 'plugins', 'screenshots', 'servers', 'session', 'settings', 'shell', 'update', 'versions', 'wardrobe', 'world'])
    expect(JSON.stringify(Object.keys(b))).not.toMatch(/ipc/i)
  })

  it('subscriptions use the push channels, deliver values and unsubscribe', () => {
    const { ipc, listeners } = fakeIpc()
    const b = createBridge(ipc)
    const got: unknown[] = []
    const offs = [b.on.resume(() => got.push('resume')), b.on.gameState((s) => got.push(s)), b.on.gameLog((l) => got.push(l)), b.on.sessionChanged((s) => got.push(s)), b.on.updateState((s) => got.push(s)), b.on.serversState((s) => got.push(s)), b.on.worldLink(() => got.push('world')), b.on.joinLink(() => got.push('join')), b.on.friendsState((s) => got.push(s)), b.on.friendsOpen(() => got.push('friends')), b.on.externalState((s) => got.push(s)), b.on.missingMods((s) => got.push(s))]
    expect([...listeners.keys()].sort()).toEqual([...PUSH_CHANNELS].sort())
    for (const l of listeners.get('game:log')!) l({}, ['a'] as never)
    expect(got).toEqual([['a']])
    offs.forEach((off) => off())
    for (const set of listeners.values()) expect(set.size).toBe(0)
  })
})

describe('push throttling', () => {
  function clock(): Timers & { tick(ms: number): void } {
    let t = 0
    const jobs: { at: number; fn: () => void; id: number }[] = []
    let n = 0
    return {
      now: () => t,
      setTimeout: (fn, ms) => { const id = ++n; jobs.push({ at: t + ms, fn, id }); return id },
      clearTimeout: (h) => { const i = jobs.findIndex((j) => j.id === h); if (i >= 0) jobs.splice(i, 1) },
      tick(ms) { t += ms; for (const j of jobs.filter((x) => x.at <= t).sort((a, b) => a.at - b.at)) { jobs.splice(jobs.indexOf(j), 1); j.fn() } },
    }
  }
  const prog = (n: number): GameState => ({ kind: 'installing', thenPlay: false, step: 'game', phase: 'assets', doneBytes: n, totalBytes: 100, doneFiles: n, totalFiles: 100 })

  it('sends non-progress states immediately and limits progress to 10/s with a trailing send', () => {
    const c = clock(); const sent: GameState[] = []
    const push = createStatePusher((s) => sent.push(s), c)
    push({ kind: 'checking', thenPlay: false, verify: false })
    push(prog(1)) // immediate
    for (let i = 2; i < 30; i++) { c.tick(1); push(prog(i)) } // 28 events within 28 ms
    expect(sent.length).toBe(2) // checking + the first progress
    c.tick(100)
    expect(sent.at(-1)).toMatchObject({ doneBytes: 29 }) // trailing: the latest value is not lost
    expect(sent.length).toBe(3)
    for (let s = 0; s < 10; s++) { for (let i = 0; i < 10; i++) { c.tick(10); push(prog(100 + i)) } }
    expect(sent.length).toBeLessThanOrEqual(3 + 11) // ~10 per second over 1 s
  })

  it('a non-installing state flushes at once and cancels pending progress', () => {
    const c = clock(); const sent: GameState[] = []
    const push = createStatePusher((s) => sent.push(s), c)
    push(prog(1)); push(prog(2))
    push({ kind: 'idle', install: 'installed' })
    c.tick(500)
    expect(sent.map((s) => s.kind)).toEqual(['installing', 'idle'])
  })

  it('log lines are batched at most every 250 ms (4 batches per second)', () => {
    const c = clock(); const batches: string[][] = []
    const b = createLogBatcher((l) => batches.push(l), c)
    for (let i = 0; i < 100; i++) { b.push(`l${i}`); c.tick(10) } // 1 s
    c.tick(300)
    expect(batches.length).toBeLessThanOrEqual(5)
    expect(batches.flat()).toHaveLength(100)
    expect(batches.flat()[0]).toBe('l0')
    b.push('x'); b.flush()
    expect(batches.at(-1)).toEqual(['x'])
  })
})

describe('window preferences and close guard', () => {
  const display = { workArea: { x: 0, y: 25, width: 1440, height: 875 } }
  it('restores size and position, enforces the minimum and drops off-screen positions', () => {
    expect(restoreBounds({ width: 1200, height: 700, x: 50, y: 60, maximized: false }, [display])).toEqual({ width: 1200, height: 700, x: 50, y: 60 })
    expect(restoreBounds({ width: 300, height: 300, maximized: false }, [display])).toEqual({ width: 800, height: 550 })
    expect(restoreBounds({ width: 1000, height: 650, x: 5000, y: 60, maximized: false }, [display])).toEqual({ width: 1000, height: 650 })
    expect(restoreBounds({ width: 1000, height: 650, x: -900, y: 60, maximized: false }, [display, { workArea: { x: -1920, y: 0, width: 1920, height: 1080 } }])).toMatchObject({ x: -900 })
  })

  function fakeWindow() {
    const handlers = new Map<string, (e: { preventDefault(): void }) => void>()
    return { win: { on: (ev: string, h: never) => void handlers.set(ev, h), close: vi.fn(() => handlers.get('close')?.({ preventDefault() { /* noop */ } })) }, handlers }
  }
  it('asks before closing during an install, defaults to "continue", and cancels the install on confirm', async () => {
    const { win, handlers } = fakeWindow()
    const controller = { state: () => ({ kind: 'installing' }) as GameState, cancel: vi.fn() }
    const box = vi.fn(async () => ({ response: 1, checkboxChecked: false }))
    attachCloseGuard(win as never, controller, box as never)
    const prevented = vi.fn()
    handlers.get('close')!({ preventDefault: prevented })
    expect(prevented).toHaveBeenCalled()
    expect((box.mock.calls as unknown[][])[0]![1]).toMatchObject({ message: CLOSE_COPY.title, buttons: [CLOSE_COPY.keep, CLOSE_COPY.quit], defaultId: 0 })
    await new Promise((r) => setTimeout(r, 0))
    expect(controller.cancel).toHaveBeenCalled()
    expect(win.close).toHaveBeenCalled()
  })
  it('keeps the window (and the download) when the player chooses to continue', async () => {
    const { win, handlers } = fakeWindow()
    const controller = { state: () => ({ kind: 'installing' }) as GameState, cancel: vi.fn() }
    attachCloseGuard(win as never, controller, (async () => ({ response: 0, checkboxChecked: false })) as never)
    handlers.get('close')!({ preventDefault() { /* noop */ } })
    await new Promise((r) => setTimeout(r, 0))
    expect(controller.cancel).not.toHaveBeenCalled()
    expect(win.close).not.toHaveBeenCalled()
  })
  it('shows one dialog however often close is pressed and closes only after the cancelled install has settled', async () => {
    const { win, handlers } = fakeWindow()
    let settle!: () => void
    const settled = new Promise<void>((r) => (settle = r))
    const controller = { state: () => ({ kind: 'installing' }) as GameState, cancel: vi.fn(), settled: () => settled }
    let answer!: (v: { response: number; checkboxChecked: boolean }) => void
    const box = vi.fn(() => new Promise<{ response: number; checkboxChecked: boolean }>((r) => (answer = r)))
    attachCloseGuard(win as never, controller, box as never)
    for (let i = 0; i < 3; i++) handlers.get('close')!({ preventDefault() { /* noop */ } })
    expect(box).toHaveBeenCalledTimes(1)
    answer({ response: 1, checkboxChecked: false })
    await new Promise((r) => setTimeout(r, 0))
    expect(controller.cancel).toHaveBeenCalled()
    expect(win.close).not.toHaveBeenCalled() // still writing files
    settle()
    await new Promise((r) => setTimeout(r, 0))
    expect(win.close).toHaveBeenCalledTimes(1)
  })

  it.each(['idle', 'running', 'checking', 'error'])('closes without asking in state %s', (kind) => {
    const { win, handlers } = fakeWindow()
    const box = vi.fn()
    attachCloseGuard(win as never, { state: () => ({ kind }) as GameState, cancel: vi.fn() }, box as never)
    const prevented = vi.fn()
    handlers.get('close')!({ preventDefault: prevented })
    expect(prevented).not.toHaveBeenCalled()
    expect(box).not.toHaveBeenCalled()
  })
})
