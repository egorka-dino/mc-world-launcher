import { publicError } from '@shared/errors'
import type { FriendServer, FriendsState, HostedServerState } from '@shared/friends'
import { ipcPayloadSchemas } from '@shared/ipc'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { normalizeInviteCode } from '@shared/p2pProtocol'

const ok = <T>(value: T): IpcResult<T> => ({ ok: true, value })
const fail = (code: Parameters<typeof publicError>[0]) => ({ ok: false as const, error: publicError(code) })
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const sampleFriends: FriendServer[] = [
  { code: 'K7QF2M9X', name: 'Сервер RedstoneCat', version: '26.3', type: 'fabric', hostNickname: 'RedstoneCat', online: true, connection: { state: 'idle' } },
  { code: 'H4ZT8WQP', name: 'Сервер Alex_99', version: '1.21.1', type: 'vanilla', hostNickname: 'Alex_99', online: false, connection: { state: 'idle' } },
]

/**
 * `pnpm dev:ui` stand-in for the experimental friends servers. `?friends=off|empty|host|running|failed` picks a start state;
 * buttons then walk through the real sequence (create → prepare → start → friends connect).
 */
export function createFakeFriends(scenario: string | null): { friends: LauncherBridge['friends']; subscribe: LauncherBridge['on']['friendsState'] } {
  const listeners = new Set<(s: FriendsState) => void>()
  let state: FriendsState = { enabled: scenario !== 'off', hosted: null, friends: scenario === 'empty' ? [] : sampleFriends }
  const hosted = (patch: Partial<HostedServerState>): HostedServerState => ({
    name: 'Сервер Steve', config: { version: '26.3', type: 'fabric', gameMode: 'survival', difficulty: 'normal', pvp: true, maxPlayers: 8 },
    status: 'stopped', code: 'P9MXR4TA', online: false, peers: [], ...state.hosted, ...patch,
  })
  if (scenario === 'host') state = { ...state, hosted: hosted({}) }
  if (scenario === 'running' || scenario === 'failed') {
    state = {
      ...state,
      hosted: hosted({
        status: 'running', online: true,
        peers: [
          { peer: 'a', nickname: 'RedstoneCat', verified: true, state: 'connected', path: { local: 'srflx', remote: 'srflx', protocol: 'udp', ipv6: false, rttMs: 38 } },
          { peer: 'b', nickname: 'Alex_99', verified: false, state: 'connected', path: { local: 'host', remote: 'host', protocol: 'udp', ipv6: true, rttMs: 3 } },
          ...(scenario === 'failed' ? [{ peer: 'c', nickname: 'Builder_7', verified: false, state: 'failed' as const, reason: 'both sides are behind NAT and hole punching failed' }] : []),
        ],
      }),
      friends: scenario === 'failed'
        ? state.friends.map((f, i) => (i === 0 ? { ...f, connection: { state: 'failed' as const, error: publicError('P2P_FAILED'), reason: 'both sides are behind NAT' } } : f))
        : state.friends,
    }
  }
  const set = (next: FriendsState): IpcResult<FriendsState> => {
    state = next
    for (const cb of listeners) cb(state)
    return ok(state)
  }
  const setHosted = (patch: Partial<HostedServerState>) => set({ ...state, hosted: hosted(patch) })
  const setFriend = (code: string, patch: Partial<FriendServer>) => set({ ...state, friends: state.friends.map((f) => (f.code === code ? { ...f, ...patch } : f)) })

  const friends: LauncherBridge['friends'] = {
    state: async () => ok(state),
    setEnabled: async (enabled) => set({ ...state, enabled }),
    create: async (config, acceptEula) => {
      if (!ipcPayloadSchemas['friends:create'].safeParse({ config, acceptEula }).success) return fail('INVALID_INPUT')
      await wait(400)
      return set({ ...state, hosted: hosted({ config, status: 'stopped', code: 'P9MXR4TA' }) })
    },
    update: async (config) => setHosted({ config }),
    start: async () => {
      setHosted({ status: 'preparing', progress: 0 })
      void (async () => {
        for (let i = 1; i <= 10; i++) {
          await wait(200)
          setHosted({ status: 'preparing', progress: i / 10 })
        }
        setHosted({ status: 'starting', progress: undefined })
        await wait(1500)
        setHosted({ status: 'running', online: true })
        await wait(2500)
        setHosted({ peers: [{ peer: 'a', nickname: 'RedstoneCat', verified: true, state: 'connecting' }] })
        await wait(1200)
        setHosted({ peers: [{ peer: 'a', nickname: 'RedstoneCat', verified: true, state: 'connected', path: { local: 'srflx', remote: 'prflx', protocol: 'udp', ipv6: false, rttMs: 41 } }] })
      })()
      return ok(state)
    },
    stop: async () => {
      setHosted({ status: 'stopping' })
      await wait(800)
      return setHosted({ status: 'stopped', online: false, peers: [] })
    },
    remove: async () => set({ ...state, hosted: null }),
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
      setFriend(code, { connection: { state: 'idle' } })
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
