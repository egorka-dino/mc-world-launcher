import { access, writeFile } from 'node:fs/promises'
import { expect, test, vi } from 'vitest'
import { LauncherJoins, readQuickPlayJoin } from '../../src/adapters/servers/launcherJoins'
import type { GameProcessHandle } from '../../src/core/ports'

const joined = (id: string, type = 'multiplayer') =>
  JSON.stringify([{ type, id, lastPlayedTime: '2026-12-18T12:49:38.494574Z', gamemode: 'survival' }])

test('recognizes the multiplayer join file and normalizes the default port', () => {
  expect(readQuickPlayJoin(joined('EXAMPLE.test:25565'))?.address).toBe('example.test')
  expect(readQuickPlayJoin(joined('example.test:25579'))?.address).toBe('example.test:25579')
  expect(readQuickPlayJoin(joined('example.test', 'singleplayer'))).toBeUndefined()
})

test('says at the end of the game where the player got in, listed or not', async () => {
  const finished = vi.fn()
  const joins = new LauncherJoins({ origin: 'https://mc-world.test', version: '1', os: 'darwin', servers: () => [], finished })
  for (const [text, expected] of [[joined('Other.test:25565'), ['other.test']], ['', []]] as const) {
    const monitor = await joins.prepare('Steve')
    let finish: Parameters<GameProcessHandle['onExit']>[0] | undefined
    monitor.watch({ pid: 1, onOutput: vi.fn(), onExit: cb => { finish = cb }, kill: vi.fn() })
    if (text) await writeFile(monitor.path, text)
    finish?.(0, null)
    await vi.waitFor(() => expect(finished).toHaveBeenLastCalledWith(new Set(expected)))
  }
  expect(finished).toHaveBeenCalledTimes(2)
})

test.each(['example.test:25565', 'other.test'])('reports only a successful join to a listed server (%s)', async address => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
  const joins = new LauncherJoins({
    origin: 'https://mc-world.test',
    version: '0.13.0',
    os: 'darwin',
    servers: () => [{ id: 'listed', address: 'example.test', port: null, name: 'Example', players: null, status: 'online', version: '26.3' }],
    fetch: send,
  })
  const monitor = await joins.prepare('Offline_Player')
  try {
    let finish: Parameters<GameProcessHandle['onExit']>[0] | undefined
    monitor.watch({ pid: 1, onOutput: vi.fn(), onExit: cb => { finish = cb }, kill: vi.fn() })
    await writeFile(monitor.path, joined(address))
    finish?.(0, null)
    await vi.waitFor(async () => await expect(access(monitor.path)).rejects.toMatchObject({ code: 'ENOENT' }))
    if (address.startsWith('example.')) {
      expect(send).toHaveBeenCalledTimes(1)
      const [url, request] = send.mock.calls[0]!
      expect(String(url)).toBe('https://mc-world.test/api/launcher/joins')
      expect(JSON.parse(String(request?.body))).toEqual({ serverId: 'listed', nickname: 'Offline_Player', version: '0.13.0', os: 'darwin' })
    } else {
      expect(send).not.toHaveBeenCalled()
    }
  } finally {
    await monitor.dispose()
  }
})
