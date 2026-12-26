import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { freePort, spawnServer } from '../../src/adapters/hosting/serverProcess'
import { HostedServerController, parseProperties } from '../../src/core/services/HostedServer'
import type { HostedConfig } from '../../src/shared/friends'

const fixture = resolve('tests/fixtures/fake-server.mjs')
const config: HostedConfig = { version: '26.3', type: 'vanilla', gameMode: 'creative', difficulty: 'hard', pvp: false, maxPlayers: 5 }
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }

function controller(over: Partial<ConstructorParameters<typeof HostedServerController>[0]> = {}) {
  const jars: string[] = []
  const c = new HostedServerController({
    ensureJava: async () => ({ path: process.execPath, version: '25.0.1', major: 25, arch: 'arm64', source: 'managed' }),
    ensureJar: async (dir, _config, _features, onProgress) => {
      jars.push(dir)
      onProgress(0.5)
      return 'server.jar'
    },
    // "java" is node running the fake server; the launcher's JVM arguments follow and are recorded by it.
    spawn: (_java, args, cwd) => spawnServer(process.execPath, [fixture, ...args], cwd),
    freePort,
    memoryMb: () => 2048,
    logger,
    stopTimeoutMs: 1500,
    ...over,
  })
  return { c, jars }
}

describe('hosted server controller', () => {
  it('writes the EULA and properties, starts on a loopback port and stops gracefully with `stop`', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcwl-srv-'))
    const { c } = controller()
    const seen: string[] = []
    c.onChange((s) => seen.push(s.status))
    await c.create(dir, 'Сервер Steve', config)
    expect(await readFile(join(dir, 'eula.txt'), 'utf8')).toContain('eula=true')
    const port = await c.start(dir, config)
    expect(port).toBeGreaterThan(0)
    expect(c.state()).toMatchObject({ status: 'running', port })
    const props = parseProperties(await readFile(join(dir, 'server.properties'), 'utf8'))
    expect(Object.fromEntries(props)).toMatchObject({
      'server-ip': '127.0.0.1', 'server-port': String(port), 'online-mode': 'false', 'enable-rcon': 'false', 'enable-query': 'false',
      gamemode: 'creative', difficulty: 'hard', pvp: 'false', 'max-players': '5', motd: 'Сервер Steve',
    })
    expect(JSON.parse(await readFile(join(dir, 'fake-args.json'), 'utf8'))).toEqual(['-Xms1024M', '-Xmx2048M', '-jar', 'server.jar', 'nogui'])
    await expect(c.start(dir, config)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await c.stop()
    expect(await readFile(join(dir, 'saved'), 'utf8')).toBe('yes')
    expect(c.state().status).toBe('stopped')
    expect(seen).toEqual(['preparing', 'preparing', 'starting', 'running', 'stopping', 'stopped'])
    expect(c.log().some((l) => l.includes('Done ('))).toBe(true)
  })

  it('reports a server that exits before it is ready', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcwl-srv-'))
    await writeFile(join(dir, 'fake-mode'), 'crash')
    const { c } = controller()
    await c.create(dir, 'x', config)
    await expect(c.start(dir, config)).rejects.toMatchObject({ code: 'LAUNCH_FAILED' })
    expect(c.state()).toMatchObject({ status: 'error', error: { code: 'LAUNCH_FAILED' } })
    expect(c.state().error?.details).toContain('Failed to start')
  })

  it('kills a server that ignores `stop` after the timeout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcwl-srv-'))
    await writeFile(join(dir, 'fake-mode'), 'hang')
    const { c } = controller()
    await c.create(dir, 'x', config)
    await c.start(dir, config)
    const started = Date.now()
    await c.stop()
    expect(Date.now() - started).toBeGreaterThanOrEqual(1400)
    expect(c.state().status).toBe('stopped')
  })

  it('a stop at the very last moment before the process leaves no Java behind', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcwl-srv-')), spawn = vi.fn()
    let port: (n: number) => void = () => undefined, asked: () => void = () => undefined
    const waiting = new Promise<void>((r) => { asked = r })
    const { c } = controller({ spawn, freePort: () => { asked(); return new Promise((r) => { port = r }) } })
    const started = expect(c.start(dir, config)).rejects.toMatchObject({ code: 'CANCELLED' })
    await waiting
    const stopped = c.stop()
    port(25599)
    await Promise.all([stopped, started])
    expect(spawn).not.toHaveBeenCalled()
    expect(c.state()).toMatchObject({ status: 'stopped', port: null })
  })

  it.each(['ok', 'hang'])('a stop while the server is starting ends it for good and is no crash (%s)', async (mode) => {
    const dir = await mkdtemp(join(tmpdir(), 'mcwl-srv-'))
    await writeFile(join(dir, 'fake-mode'), mode)
    const { c } = controller(), seen: string[] = []
    await c.create(dir, 'x', config)
    c.onChange((s) => { seen.push(s.status); if (s.status === 'starting') setTimeout(() => void c.stop(), 0) })
    await expect(c.start(dir, config)).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(c.state().status).toBe('stopped')
    expect(seen).not.toContain('error')
    expect(seen).not.toContain('running')
    expect(c.isActive()).toBe(false)
  })

  it('a failed download leaves an error state and nothing running', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcwl-srv-'))
    const { c } = controller({ ensureJar: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }) } })
    await expect(c.start(dir, config)).rejects.toBeTruthy()
    expect(c.state()).toMatchObject({ status: 'error', error: { code: 'NETWORK_OFFLINE' } })
    expect(c.isActive()).toBe(false)
  })
})
