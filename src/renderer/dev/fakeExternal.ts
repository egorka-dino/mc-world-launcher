import { publicError } from '@shared/errors'
import type { ExternalServer, ExternalServersState } from '@shared/externalServers'
import { ipcPayloadSchemas } from '@shared/ipc'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { parseServerAddress } from '@shared/servers'

const ok = <T>(value: T): IpcResult<T> => ({ ok: true, value })
const fail = (code: Parameters<typeof publicError>[0]) => ({ ok: false as const, error: publicError(code) })
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const server = (address: string, patch: Partial<ExternalServer> = {}): ExternalServer => ({
  address, name: address, status: 'online', version: '1.21.1', autoVersion: '1.21.1', pinned: false, players: { online: 12, max: 100 }, icon: null, checksLicense: false, refused: false, joining: false, ...patch,
})
const sample = [
  server('play.skyblock.example', { name: 'Небесные острова', players: { online: 214, max: 1000 } }),
  server('big.network.example', { name: 'Большая сеть мини-игр', version: '26.3', autoVersion: '26.3', players: { online: 48_213, max: 200_000 } }),
  server('vanilla.example:25570', { name: 'Только лицензия', version: '26.3', autoVersion: '26.3', players: { online: 3, max: 20 }, checksLicense: true }),
  server('school.example', { name: 'Школьный сервер', status: 'offline', players: null, version: '1.20.1', autoVersion: '1.20.1' }),
]

/** `pnpm dev:ui` stand-in for third-party servers: `?external=list|loading|checking|empty|offline|failed|refused`. */
export function createFakeExternal(scenario: string | null): { external: LauncherBridge['external']; subscribe: LauncherBridge['on']['externalState'] } {
  const listeners = new Set<(s: ExternalServersState) => void>()
  let state: ExternalServersState = { servers: sample, loading: false, failed: false }
  if (scenario === 'loading') state = { servers: [], loading: true, failed: false }
  if (scenario === 'empty') state = { ...state, servers: [] }
  if (scenario === 'failed') state = { ...state, servers: sample.slice(0, 1), failed: true }
  if (scenario === 'checking') state = { ...state, servers: sample.map((s) => ({ ...s, status: 'checking', version: null, players: null, checksLicense: false })) }
  if (scenario === 'offline') state = { ...state, servers: sample.map((s) => ({ ...s, status: 'offline', players: null, checksLicense: false })) }
  if (scenario === 'refused') state = { ...state, servers: sample.map((s) => ({ ...s, refused: s.checksLicense || s.status === 'offline' })) }
  const set = (servers: ExternalServer[]): IpcResult<ExternalServersState> => {
    state = { ...state, servers }
    for (const cb of listeners) cb(state)
    return ok(state)
  }
  const patch = (address: string, change: Partial<ExternalServer>) => set(state.servers.map((s) => (s.address === address ? { ...s, ...change } : s)))
  return {
    external: {
      state: async () => ok(state),
      refresh: async (force) => {
        if (force) await wait(500)
        return ok(state)
      },
      add: async (text) => {
        const address = parseServerAddress(text)
        if (!address) return fail('SERVER_ADDRESS_INVALID')
        if (state.servers.some((s) => s.address === address)) return fail('SERVER_EXISTS')
        const added = set([...state.servers, server(address, { status: 'checking', version: null, autoVersion: null, players: null })])
        void wait(900).then(() => patch(address, server(address)))
        return added
      },
      update: async (address, name, version) => {
        if (!ipcPayloadSchemas['external:update'].safeParse({ address, name, version }).success) return fail('INVALID_INPUT')
        const auto = state.servers.find((s) => s.address === address)?.autoVersion ?? null
        return patch(address, { name, version: version ?? auto, pinned: version !== null })
      },
      remove: async (address) => set(state.servers.filter((s) => s.address !== address)),
      play: async (address) => {
        patch(address, { joining: true })
        await wait(600)
        patch(address, { joining: false })
        return ok(undefined)
      },
    },
    subscribe: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }
}
