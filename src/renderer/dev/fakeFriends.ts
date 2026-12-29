import { samplePlugins } from './fakePlugins'
import { publicError } from '@shared/errors'
import type { FriendServer, FriendsState, HostedServerState } from '@shared/friends'
import { ipcPayloadSchemas } from '@shared/ipc'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { normalizeInviteCode } from '@shared/p2pProtocol'
import { addonKind } from '@shared/addons'
import type { AddonMismatch, ServerAddon } from '@shared/addons'
import type { AddonKind, CatalogMod } from '@shared/mods'

const ok = <T>(value: T): IpcResult<T> => ({ ok: true, value })
const fail = (code: Parameters<typeof publicError>[0]) => ({ ok: false as const, error: publicError(code) })
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const sampleFriends: FriendServer[] = [
  { code: 'K7QF2M9X', name: 'Сервер RedstoneCat', version: '26.3', type: 'fabric', hostNickname: 'RedstoneCat', online: true, connection: { state: 'idle' } },
  { code: 'H4ZT8WQP', name: 'Сервер Alex_99', version: '1.21.1', type: 'vanilla', hostNickname: 'Alex_99', online: false, connection: { state: 'idle' } },
]

export const sampleAddons: Record<AddonKind, CatalogMod[]> = {
  plugin: [
    { id: 'fALzjamp', title: 'Chunky', description: 'Заранее создаёт мир, чтобы он не тормозил', icon: null, downloads: 12_400_000 },
    { id: 'OhduvhIc', title: 'VeinMiner', description: 'Добывает всю жилу руды сразу', icon: null, downloads: 9_100_000 },
    { id: 'vE2FN5qn', title: 'Let Me Despawn', description: 'Меньше лишних мобов, сервер работает быстрее', icon: null, downloads: 6_300_000 },
  ],
  'server-mod': [
    { id: 'P7dR8mSH', title: 'Fabric API', description: 'Нужен большинству модов', icon: null, downloads: 190_000_000 },
    { id: 'gvQqBUqZ', title: 'Lithium', description: 'Ускоряет сервер', icon: null, downloads: 81_000_000 },
    { id: 'uXXizFIs', title: 'FerriteCore', description: 'Меньше расход памяти', icon: null, downloads: 95_000_000 },
    { id: 'lhGA9TYQ', title: 'Architectury API', description: 'Нужен модам с новыми блоками', icon: null, downloads: 77_000_000, friends: true },
  ],
}
const wrongMod: AddonMismatch = { title: 'Lithium', kind: 'server-mod', version: '26.3', games: [{ from: '26.4', to: '26.4' }], hash: 'a'.repeat(128), better: { project: 'uXXizFIs', version: 'mc26.3-0.26.6-fabric' } }
const wrongPlugin: AddonMismatch = { title: 'Chunky', kind: 'plugin', version: '26.3', games: [{ from: '26.4', to: null }], hash: 'b'.repeat(128), better: null }
const addon = (mod: CatalogMod, patch: Partial<ServerAddon> = {}): ServerAddon => ({
  file: `${mod.title}.jar`, id: mod.id, title: mod.title, description: mod.description, icon: null, version: '1.4.2', enabled: true, source: 'modrinth', friends: mod.friends === true, missing: [], ...(patch.source ? {} : { pinned: false }), ...patch,
})
const fromLauncher = (title: string, version: string): ServerAddon => ({ file: `${title}.jar`, id: null, title, description: '', icon: null, version, enabled: true, source: 'launcher', friends: false, missing: [] })

/**
 * `pnpm dev:ui` stand-in for the friends servers. `?friends=empty|host|running|failed|crashed|rows|updates|updates-running|wrong|wrong-plugin|mods|mods-failed|mods-unknown|mods-replaced` picks a start state;
 * buttons then walk through the real sequence (create → prepare → start → friends connect).
 */
export function createFakeFriends(scenario: string | null): { friends: LauncherBridge['friends']; subscribe: LauncherBridge['on']['friendsState'] } {
  const listeners = new Set<(s: FriendsState) => void>()
  let state: FriendsState = { servers: [], friends: scenario === 'empty' ? [] : sampleFriends, link: 'on', nickname: 'Steve' }
  const hosted = (patch: Partial<HostedServerState>): HostedServerState => ({
    id: crypto.randomUUID(), name: 'Сервер Steve', config: { version: '26.3', type: 'fabric', gameMode: 'survival', difficulty: 'normal', pvp: true, maxPlayers: 8 }, features: [],
    addons: { count: 0, restart: false, busy: false }, status: 'stopped', code: 'P9MXR4TA', online: false, peers: [], players: [], operators: [], site: true, ...patch,
  })
  const mobs = hosted({ name: 'Мобы и друзья', features: ['mobs'], config: { version: '26.3', type: 'paper', gameMode: 'creative', difficulty: 'easy', pvp: false, maxPlayers: 8 }, code: 'W3KD8NQZ', site: false })
  const old = hosted({ name: 'Старый мир', config: { version: '26.3', type: 'vanilla', gameMode: 'survival', difficulty: 'easy', pvp: false, maxPlayers: 8 }, code: 'T6BN4HXA', addons: null })
  const paper = { ...mobs, name: 'Бумажный сервер', features: [] }
  if (scenario === 'rows') {
    state = {
      ...state,
      servers: [
        { ...old, name: 'Обычный сервер', config: { ...old.config, version: '26.4' } },
        hosted({ name: 'Модный сервер' }),
        paper,
      ],
      friends: [],
    }
  }
  if (scenario?.startsWith('mods')) {
    const mods = {
      mods: { state: 'installing' as const, done: 2_900_000, total: 4_600_000 },
      'mods-failed': { state: 'failed' as const, error: publicError('SERVER_MODS_FAILED') },
      'mods-unknown': { state: 'unknown' as const, mods: [{ id: 'castle_blocks', name: 'Castle Blocks' }, { id: 'our-mobs', name: 'Наши мобы' }] },
      'mods-replaced': { state: 'ready' as const, replaced: ['Fabric API'] },
    }[scenario]
    state = { ...state, friends: state.friends.map((f, i) => (i === 0 ? { ...f, connection: { state: 'connected' as const, port: 51234 }, mods } : f)) }
  }
  if (scenario === 'updates-running') state = { ...state, servers: [hosted({ status: 'running', online: true, players: ['Steve'], operators: ['Steve'] })] }
  if (scenario === 'updates' || scenario === 'host' || scenario === 'crashed' || scenario?.startsWith('wrong')) state = { ...state, servers: [hosted({}), mobs, old] }
  if (scenario === 'running' || scenario === 'failed') {
    state = {
      ...state,
      servers: [
        hosted({
          status: 'running', online: true, players: ['Steve', 'RedstoneCat', 'Alex_99'], operators: ['Steve'],
          peers: [
            { peer: 'a', nickname: 'RedstoneCat', verified: true, state: 'connected', path: { local: 'srflx', remote: 'srflx', protocol: 'udp', ipv6: false, rttMs: 38 } },
            { peer: 'b', nickname: 'Alex_99', verified: false, state: 'connected', path: { local: 'host', remote: 'host', protocol: 'udp', ipv6: true, rttMs: 3 } },
            ...(scenario === 'failed' ? [{ peer: 'c', nickname: 'Builder_7', verified: false, state: 'failed' as const, reason: 'both sides are behind NAT and hole punching failed' }] : []),
          ],
        }),
        mobs,
      ],
      friends: scenario === 'failed'
        ? state.friends.map((f, i) => (i === 0 ? { ...f, connection: { state: 'failed' as const, error: publicError('P2P_FAILED'), reason: 'both sides are behind NAT' } } : f))
        : state.friends,
    }
  }
  const addons = new Map<string, ServerAddon[]>()
  for (const { id, config, features, name } of state.servers) {
    const [first, second] = sampleAddons['server-mod']
    addons.set(id, scenario === 'rows' && id === paper.id ? sampleAddons.plugin.map((mod) => addon(mod))
      : features.includes('mobs')
      ? [fromLauncher('BetterModel', '3.7.0'), fromLauncher('BetterMob', '1.3.0'), fromLauncher('MCW Mob Pack', '0.9.0'), addon(sampleAddons.plugin[0]!), addon(sampleAddons.plugin[2]!, { file: 'mine.jar', id: null, title: 'Мой плагин', description: 'Лежит в папке сервера', source: 'own', enabled: false })]
      : config.type === 'fabric' && name === 'Сервер Steve' ? [addon(first!), addon(second!), addon(sampleAddons['server-mod'][3]!)] : [])
  }
  const counted = (s: HostedServerState): HostedServerState => (s.addons ? { ...s, addons: { ...s.addons, count: addons.get(s.id)?.length ?? 0 } } : s)
  state = { ...state, servers: state.servers.map(counted) }
  if (scenario === 'crashed') {
    const [fabric, paper] = state.servers
    state.servers[0] = { ...fabric!, status: 'error', error: publicError('ADDON_FAILED', { name: 'Lithium' }), addons: { ...fabric!.addons!, culprit: { file: 'Lithium.jar', title: 'Lithium' } } }
    state.servers[1] = { ...paper!, status: 'error', error: publicError('SERVER_FAILED') }
  }
  // `updates…`: the first two have newer versions, one of them does not fit, and there is a copy.
  const newer = scenario?.startsWith('updates') ? ['Fabric API', 'Lithium'] : []
  let copy = newer.length ? '2026-12-28T15:40:00Z' : null, waits = false
  const change = async (id: string, edit: (list: ServerAddon[], kind: AddonKind) => ServerAddon[] | Parameters<typeof publicError>[0]): Promise<IpcResult<ServerAddon[]>> => {
    const server = state.servers.find((s) => s.id === id), kind = server && addonKind(server)
    if (!server?.addons || !kind) return fail('INVALID_INPUT')
    setHosted(id, { addons: { ...server.addons, busy: true } })
    await wait(300)
    const next = edit(addons.get(id) ?? [], kind)
    if (typeof next !== 'string') addons.set(id, next)
    const running = state.servers.find((s) => s.id === id)?.status === 'running', failed = typeof next === 'string'
    setHosted(id, { addons: { count: addons.get(id)!.length, restart: server.addons.restart || (running && !failed), busy: false }, ...(server.status === 'error' && !failed ? { status: 'stopped', error: undefined } : {}) })
    return typeof next === 'string' ? fail(next) : ok(next)
  }
  const set = (next: FriendsState): IpcResult<FriendsState> => {
    state = next
    for (const cb of listeners) cb(state)
    return ok(state)
  }
  const setHosted = (id: string, patch: Partial<HostedServerState>) => set({ ...state, servers: state.servers.map((s) => (s.id === id ? { ...s, ...patch } : s)) })
  const setFriend = (code: string, patch: Partial<FriendServer>) => set({ ...state, friends: state.friends.map((f) => (f.code === code ? { ...f, ...patch } : f)) })

  const friends: LauncherBridge['friends'] = {
    state: async () => ok(state),
    create: async (name, config, acceptEula) => {
      if (!ipcPayloadSchemas['friends:create'].safeParse({ name, config, acceptEula }).success) return fail('INVALID_INPUT')
      await wait(400)
      return set({ ...state, servers: [...state.servers, hosted({ name, config })] })
    },
    update: async (id, config) => setHosted(id, { config }),
    start: async (id) => {
      setHosted(id, { status: 'preparing', progress: 0 })
      void (async () => {
        for (let i = 1; i <= 10; i++) {
          await wait(200)
          setHosted(id, { status: 'preparing', progress: i / 10 })
        }
        setHosted(id, { status: 'starting', progress: undefined })
        await wait(1500)
        setHosted(id, { status: 'running', online: true, players: ['Steve'], operators: ['Steve'] })
        await wait(2500)
        setHosted(id, { peers: [{ peer: 'a', nickname: 'RedstoneCat', verified: true, state: 'connecting' }] })
        await wait(1200)
        setHosted(id, { peers: [{ peer: 'a', nickname: 'RedstoneCat', verified: true, state: 'connected', path: { local: 'srflx', remote: 'prflx', protocol: 'udp', ipv6: false, rttMs: 41 } }] })
      })()
      return ok(state)
    },
    stop: async (id) => {
      setHosted(id, { status: 'stopping' })
      await wait(800)
      return setHosted(id, { status: 'stopped', online: false, peers: [], players: [], operators: [] })
    },
    remove: async (id) => set({ ...state, servers: state.servers.filter((s) => s.id !== id) }),
    site: async (id, on) => setHosted(id, { site: on }),
    operator: async (id, nickname, on) => {
      await wait(150)
      const others = state.servers.find((s) => s.id === id)?.operators.filter((name) => name !== nickname) ?? []
      return setHosted(id, { operators: on ? [...others, nickname] : others })
    },
    restart: async (id) => {
      const server = state.servers.find((s) => s.id === id)
      await friends.stop(id)
      if (server?.addons) setHosted(id, { addons: { ...server.addons, restart: false, updateWaits: false } })
      if (waits) addons.set(id, (addons.get(id) ?? []).map((a) => (newer.includes(a.title) ? { ...a, version: '1.5.0' } : a)))
      waits = false
      return friends.start(id)
    },
    addons: async (id) => ok(addons.get(id) ?? []),
    addonChange: (id, request) => change(id, (list, kind) => {
      const plugin = request.action === 'install' && samplePlugins.find(({ id }) => id === request.project)
      if (plugin) return [...list.filter(({ id }) => id !== plugin.id), addon({ id: plugin.id, title: plugin.name, description: plugin.summary, icon: null, downloads: 0, friends: true }, { source: 'mcworld', version: plugin.versions[0]!.version })]
      if (request.action === 'install') return [...list, addon(sampleAddons[kind].find((mod) => mod.id === request.project)!)]
      if (request.action === 'pin' || request.action === 'unpin') return list.map((a) => (a.file === request.file ? { ...a, pinned: request.action === 'pin' } : a))
      if (request.action === 'remove') return list.filter((a) => a.file !== request.file)
      return list.map((a) => (a.file === request.file ? { ...a, enabled: request.action === 'enable', file: request.action === 'enable' ? a.file.replace('.disabled', '') : `${a.file}.disabled` } : a))
    }),
    addonFile: async (id) => {
      // `wrong…`: the file is for another Minecraft.
      if (scenario?.startsWith('wrong')) return ok({ ask: scenario === 'wrong' ? wrongMod : wrongPlugin })
      const result = await change(id, () => 'ADDON_INVALID')
      return result.ok ? ok({ list: result.value }) : result
    },
    addonFileAnyway: async (id) => {
      const { title } = scenario === 'wrong' ? wrongMod : wrongPlugin, result = await change(id, (list) => [...list, addon({ id: '', title, description: '', icon: null, downloads: 0 }, { id: null, source: 'file' })])
      return result.ok ? ok({ list: result.value }) : result
    },
    addonUpdates: async (id) => ok({ titles: (addons.get(id) ?? []).some(({ version, pinned }) => version === '1.5.0' || pinned) ? [] : newer, copy }),
    renewAddons: async (id) => {
      const server = state.servers.find((s) => s.id === id)!
      if (server.status === 'running') {
        waits = true
        setHosted(id, { addons: { ...server.addons!, updateWaits: true } })
        return ok({ list: addons.get(id) ?? [], kept: [], waiting: true })
      }
      const result = await change(id, (list) => list.map((a) => (a.title === newer[0] ? { ...a, version: '1.5.0' } : a)))
      copy = '2026-12-29T14:05:00Z'
      return result.ok ? ok({ list: result.value, kept: newer.slice(1), waiting: false }) : result
    },
    restoreCopy: async (id) => {
      copy = '2026-12-29T14:10:00Z'
      return change(id, (list) => list.map((a) => ({ ...a, version: '1.4.2' })))
    },
    playOwn: async () => ok(undefined),
    serverLog: async () => ok(['[Server thread/INFO]: Starting minecraft server version 26.3', '[Server thread/INFO]: Preparing level "world"', '[Server thread/INFO]: Done (3.412s)! For help, type "help"']),
    openServerDir: async () => ok(undefined),
    add: async (raw) => {
      const code = normalizeInviteCode(raw)
      await wait(300)
      if (!code) return fail('INVITE_NOT_FOUND')
      if (state.friends.some((f) => f.code === code)) return ok(state)
      return set({ ...state, friends: [{ code, name: 'Сервер Builder_7', version: '26.4', type: 'vanilla', hostNickname: 'Builder_7', online: true, connection: { state: 'idle' } }, ...state.friends] })
    },
    forget: async (code) => set({ ...state, friends: state.friends.filter((f) => f.code !== code) }),
    refresh: async () => ok(state),
    connect: async (code) => {
      setFriend(code, { connection: { state: 'connecting' } })
      await wait(1500)
      setFriend(code, { connection: { state: 'connected', port: 51234, path: { local: 'srflx', remote: 'srflx', protocol: 'udp', ipv6: false, rttMs: 37 } } })
      return ok(51234)
    },
    play: async (code) => {
      const friend = state.friends.find((f) => f.code === code)
      if (!friend?.online) {
        setFriend(code, { connection: { state: 'failed', error: publicError('HOST_OFFLINE') } })
        return fail('HOST_OFFLINE')
      }
      const r = await friends.connect(code)
      return r.ok ? ok(undefined) : r
    },
    disconnect: async (code) => {
      setFriend(code, { connection: { state: 'idle' }, mods: undefined })
      return ok(undefined)
    },
  }
  return {
    friends,
    subscribe: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }
}
