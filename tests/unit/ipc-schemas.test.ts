import { describe, expect, it } from 'vitest'
import { INVOKE_CHANNELS, PUSH_CHANNELS, ipcPayloadSchemas } from '../../src/shared/ipc'
import type { IpcPayloadChannel } from '../../src/shared/ipc'

const channels = Object.keys(ipcPayloadSchemas) as IpcPayloadChannel[]
const valid: Record<IpcPayloadChannel, unknown> = {
  'mods:search': { kind: 'shader', version: '1.21.1', query: 'Sodium', offset: 0 },
  'mods:details': { kind: 'shader', version: '1.21.1', id: 'HVnmMxH1' },
  'mods:translations': { field: 'summary', items: [{ id: 'AANobbMI', text: 'Performance mod' }] },
  'mods:list': { version: '1.21.1' },
  'mods:change': { kind: 'mod', version: '1.21.1', id: 'AANobbMI', action: 'install' },
  'plugins:list': { kind: 'server-mod', version: '26.3' },
  'configs:list': { target: { kind: 'game', version: '26.3' } },
  'configs:read': { target: { kind: 'server', id: 'srv-1' }, path: 'plugins/Chunky/config.yml' },
  'configs:save': { target: { kind: 'server', id: 'srv-1' }, path: 'config/lithium.properties', revision: 'a'.repeat(64), text: 'a=1', force: false },
  'configs:restore': { target: { kind: 'game', version: '26.3' }, path: 'config/sodium-options.json', revision: 'a'.repeat(64) },
  'settings:update': { memoryMb: 4096 },
  'session:setNickname': { nickname: 'Steve' },
  'session:selectAccount': { id: null },
  'session:signIn': { id: null },
  'session:signOut': { id: '336edf2f-5440-3042-a4c9-f112227e3de9' },
  'servers:players': { id: '336edf2f-5440-3042-a4c9-f112227e3de9' },
  'versions:list': { includeUnverified: false },
  'playtime:intervals': { start: 0, end: 100 },
  'game:playServer': { serverId: 'srv-1' },
  'join:play': { kind: 'external', address: 'play.example.com:25570' },
  'world:play': { seed: '-9223372036854775808', version: '26.3' },
  'java:validate': { path: '/Library/Java/bin/java' },
  'diag:recentLog': { lines: 100 },
  'wardrobe:list': { accountId: '336edf2f-5440-3042-a4c9-f112227e3de9', kind: 'skins', cursor: null },
  'wardrobe:texture': { accountId: '336edf2f-5440-3042-a4c9-f112227e3de9', kind: 'capes', id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', revision: 2 },
  'wardrobe:select': { accountId: '336edf2f-5440-3042-a4c9-f112227e3de9', kind: 'capes', id: null, previousId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
  'screenshots:image': { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', size: 'full' },
  'screenshots:copy': { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
  'screenshots:shareTelegram': { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
  'screenshots:reveal': { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
  'screenshots:trash': { id: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
  'friends:create': { name: 'Мир', config: { version: '26.3', type: 'fabric', gameMode: 'survival', difficulty: 'normal', pvp: true, maxPlayers: 8 }, acceptEula: true },
  'friends:start': { id: 'srv-1' },
  'friends:stop': { id: 'srv-1' },
  'friends:delete': { id: 'srv-1' },
  'friends:site': { id: 'srv-1', on: true },
  'friends:operator': { id: 'srv-1', nickname: 'Alex_99', on: true },
  'friends:restart': { id: 'srv-1' },
  'friends:addons': { id: 'srv-1' },
  'friends:addonChange': { id: 'srv-1', change: { action: 'install', project: 'fALzjamp' } },
  'friends:addonFile': { id: 'srv-1' },
  'friends:addonFileAnyway': { id: 'srv-1' },
  'friends:addonUpdates': { id: 'srv-1' },
  'friends:renewAddons': { id: 'srv-1' },
  'friends:restoreCopy': { id: 'srv-1' },
  'mods:skipped': { version: '26.4' },
  'mods:moveOffer': { version: '26.4' },
  'mods:movePlan': { version: '26.4', from: '26.3' },
  'mods:move': { version: '26.4' },
  'mods:hideMove': { version: '26.4' },
  'mods:turnOn': { version: '26.4', key: 'a'.repeat(128) },
  'friends:playOwn': { id: 'srv-1' },
  'friends:serverLog': { id: 'srv-1' },
  'friends:openServerDir': { id: 'srv-1' },
  'friends:update': { id: 'srv-1', config: { version: '26.3', type: 'vanilla', gameMode: 'creative', difficulty: 'peaceful', pvp: false, maxPlayers: 2 } },
  'friends:add': { code: 'https://example.workers.dev/j/ABCD-EFGH' },
  'friends:forget': { code: 'ABCDEFGH' },
  'friends:connect': { code: 'ABCDEFGH' },
  'friends:play': { code: 'ABCDEFGH', without: ['castle_blocks'] },
  'friends:disconnect': { code: 'ABCDEFGH' },
  'external:refresh': { force: false },
  'external:add': { address: 'Play.Example.com:25565' },
  'external:update': { address: 'play.example.com', name: 'Мой', version: null },
  'external:remove': { address: 'play.example.com' },
  'external:play': { address: 'play.example.com:25570' },
}

describe('IPC payload schemas', () => {
  it('cover exactly the channels that carry a payload and all are real invoke channels', () => {
    expect(new Set(channels)).toEqual(new Set(Object.keys(valid)))
    for (const c of channels) expect(INVOKE_CHANNELS).toContain(c)
  })

  it('has unique, namespaced channel names and no token channels', () => {
    expect(new Set(INVOKE_CHANNELS).size).toBe(INVOKE_CHANNELS.length)
    for (const c of [...INVOKE_CHANNELS, ...PUSH_CHANNELS]) expect(c).toMatch(/^[a-z]+:[A-Za-z]+$/)
    expect([...INVOKE_CHANNELS, ...PUSH_CHANNELS].some((c) => /token|deviceCode/i.test(c))).toBe(false)
  })

  it.each(channels)('%s accepts its valid payload', (c) => {
    expect(ipcPayloadSchemas[c].safeParse(valid[c]).success).toBe(true)
  })

  it.each(channels)('%s rejects non-objects', (c) => {
    for (const bad of [undefined, null, 'x', 42, true, [], () => 1]) expect(ipcPayloadSchemas[c].safeParse(bad).success).toBe(false)
  })

  it.each(channels.filter((c) => c !== 'settings:update'))('%s rejects a missing field and unknown extra keys', (c) => {
    expect(ipcPayloadSchemas[c].safeParse({}).success).toBe(false)
    expect(ipcPayloadSchemas[c].safeParse({ ...(valid[c] as object), extra: 1 }).success).toBe(false)
  })

  describe('settings:update', () => {
    const s = ipcPayloadSchemas['settings:update']
    it('accepts partial patches, rejects wrong types, bad values, unknown keys', () => {
      expect(s.safeParse({}).success).toBe(true)
      expect(s.safeParse({ memoryMb: '4096' }).success).toBe(false)
      expect(s.safeParse({ memoryMb: -1 }).success).toBe(false)
      expect(s.safeParse({ memoryMb: 1e9 }).success).toBe(false)
      expect(s.safeParse({ gameDir: 'relative' }).success).toBe(false)
      expect(s.safeParse({ gameDir: '/' + 'a'.repeat(2000) }).success).toBe(false)
      expect(s.safeParse({ selectedVersion: 'x'.repeat(200) }).success).toBe(false)
      expect(s.safeParse({ profile: { username: 'a' } }).success).toBe(false)
      expect(s.safeParse({ unknownKey: 1 }).success).toBe(false)
      expect(s.safeParse({ java: { mode: 'custom' } }).success).toBe(false)
    })
  })

  describe('session:setNickname', () => {
    const s = ipcPayloadSchemas['session:setNickname']
    it.each(['', 'ab', 'a'.repeat(17), 'a'.repeat(5000), 'Игорь', 'a b', 123, null])('rejects %j', (nickname) => {
      expect(s.safeParse({ nickname }).success).toBe(false)
    })
    it('accepts 3 and 16 characters', () => {
      expect(s.safeParse({ nickname: 'abc' }).success).toBe(true)
      expect(s.safeParse({ nickname: 'a'.repeat(16) }).success).toBe(true)
    })
  })

  describe('versions:list', () => {
    it('requires a boolean', () => {
      const s = ipcPayloadSchemas['versions:list']
      expect(s.safeParse({ includeUnverified: 'true' }).success).toBe(false)
      expect(s.safeParse({ includeUnverified: 1 }).success).toBe(false)
      expect(s.safeParse({ includeUnverified: true }).success).toBe(true)
    })
  })

  describe('java:validate', () => {
    const s = ipcPayloadSchemas['java:validate']
    it('requires an absolute path of at most 1024 characters', () => {
      expect(s.safeParse({ path: '' }).success).toBe(false)
      expect(s.safeParse({ path: 'java' }).success).toBe(false)
      expect(s.safeParse({ path: '/' + 'a'.repeat(1024) }).success).toBe(false)
      expect(s.safeParse({ path: '/a\0b' }).success).toBe(false)
      expect(s.safeParse({ path: 5 }).success).toBe(false)
      expect(s.safeParse({ path: '/' + 'a'.repeat(1023) }).success).toBe(true)
    })
  })

  describe('diag:recentLog', () => {
    const s = ipcPayloadSchemas['diag:recentLog']
    it('bounds lines to 1..2000 integers and restricts the source', () => {
      for (const lines of [0, -1, 2001, 1.5, '10', null, Number.NaN]) expect(s.safeParse({ lines }).success).toBe(false)
      expect(s.safeParse({ lines: 1 }).success).toBe(true)
      expect(s.safeParse({ lines: 2000 }).success).toBe(true)
      expect(s.safeParse({ lines: 10, source: 'launcher' }).success).toBe(true)
      expect(s.safeParse({ lines: 10, source: 'etc/passwd' }).success).toBe(false)
    })
  })
})

describe('update channels', () => {
  it('are namespaced, carry no payload and the state push exists', () => {
    for (const c of ['update:state', 'update:check', 'update:apply']) {
      expect(INVOKE_CHANNELS).toContain(c)
      expect(Object.keys(ipcPayloadSchemas)).not.toContain(c)
    }
    expect(PUSH_CHANNELS).toContain('update:state')
  })

  it('UpdateState values are validated', async () => {
    const { updateStateSchema } = await import('../../src/shared/update')
    for (const ok of [
      { kind: 'idle' },
      { kind: 'checking' },
      { kind: 'downloading', version: '0.2.1', percent: 40 },
      { kind: 'ready', version: '0.2.1', canApplyNow: true },
      { kind: 'manual', version: '0.2.1', url: 'https://mc-world.egorka.fun/launcher' },
      { kind: 'error', code: 'UPDATE_APPLY_FAILED' },
    ]) expect(updateStateSchema.safeParse(ok).success).toBe(true)
    for (const bad of [{ kind: 'error', code: 'NOPE' }, { kind: 'downloading', version: '1', percent: 101 }, { kind: 'ready', version: '1' }, {}])
      expect(updateStateSchema.safeParse(bad).success).toBe(false)
  })
})
