import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ResourcePackSetId } from '@shared/resourcePacks'
import { ResourcePacks } from '../../src/adapters/minecraft/resourcePacks'
import { spyLogger } from '../helpers/testDeps'

it('refreshes only changed Workshop downloads and preserves the other Minecraft options and packs', async () => {
  const gameDir = await mkdtemp(join(tmpdir(), 'mcwl-workshop-'))
  const options = join(gameDir, 'options.txt')
  const zip = join(gameDir, 'resourcepacks', 'MC World Workshop.zip')
  const playerOptions = 'fov:0.25\r\nresourcePacks:["vanilla","file/Player.zip"]\r\nincompatibleResourcePacks:["file/Player.zip"]\r\n'
  const enabledOptions = playerOptions.replace('"file/Player.zip"]', '"file/Player.zip","file/MC World Workshop.zip"]')
  let bytes = Buffer.from('initial archive')
  let downloads = 0
  let manifests = 0
  let available = true
  const server = createServer((request, response) => {
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (request.url === '/api/items/resource-packs/current.json') {
      manifests++
      response.writeHead(available ? 200 : 503, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ sha256, size: bytes.length, versions: ['26.3', '26.4'] }))
    } else if (request.url === `/api/items/resource-packs/${sha256}.zip`) {
      downloads++
      response.writeHead(200, { 'Content-Length': bytes.length })
      response.end(bytes)
    } else {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not start')
    const pack = new ResourcePacks(spyLogger(), `http://127.0.0.1:${address.port}`)
    await writeFile(options, playerOptions)
    await pack.prepare(gameDir, '26.3', 'workshop')
    expect(await readFile(options, 'utf8')).toBe(enabledOptions)
    expect(await readFile(zip)).toEqual(bytes)
    expect(downloads).toBeGreaterThan(0)
    const firstDownloads = downloads
    await pack.prepare(gameDir, '26.4', 'workshop')
    expect(manifests).toBe(2)
    expect(downloads).toBe(firstDownloads)

    bytes = Buffer.from('updated archive')
    await pack.prepare(gameDir, '26.4', 'workshop')
    expect(await readFile(zip)).toEqual(bytes)
    expect(downloads).toBeGreaterThan(firstDownloads)
    available = false
    await pack.prepare(gameDir, '26.4', 'workshop')
    expect(await readFile(options, 'utf8')).toBe(enabledOptions)
    expect(await readFile(zip)).toEqual(bytes)

    await pack.prepare(gameDir, '1.21.1', 'workshop')
    expect(await readFile(options, 'utf8')).toBe(playerOptions)
    await pack.prepare(gameDir, '26.4', 'workshop')
    await pack.prepare(gameDir, '26.4', 'none')
    expect(await readFile(options, 'utf8')).toBe(playerOptions)
    expect(manifests).toBe(5)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(gameDir, { recursive: true, force: true })
  }
})

it('requests the selected set ahead of other builds and keeps its verified copy on catalog failure', async () => {
  const gameDir = await mkdtemp(join(tmpdir(), 'mcwl-packs-'))
  const directory = join(gameDir, 'resourcepacks')
  const options = join(gameDir, 'options.txt')
  const playerName = 'MC World Set 11111111-1111-4111-8111-111111111111.zip'
  const playerId = `file/${playerName}`
  const packData = [
    { id: 'workshop', name: 'Пак Мастерской', versions: ['26.3', '26.4'] },
    { id: 'set:music', name: 'Пластинки', versions: ['26.3'] },
    { id: 'set:build', name: 'Строительство', versions: ['26.3', '26.4'] },
  ].map((pack) => {
    const zip = Buffer.from(pack.name)
    return { zip, entry: { ...pack, sha256: createHash('sha256').update(zip).digest('hex'), size: zip.length } }
  })
  let mode: 'online' | 'offline' | 'legacy' | 'missing' = 'online'
  let downloads = 0
  const priorities: (string | null)[] = []
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost')
    if (mode === 'offline') {
      request.socket.destroy()
    } else if (url.pathname === '/api/launcher/resource-packs') {
      const selected = url.searchParams.get('selected')
      priorities.push(selected)
      if (mode === 'legacy') return response.writeHead(404).end()
      const entries = request.headers.authorization === 'Bearer test-token'
        // The build budget can leave music out of the general catalog. A targeted request builds it first.
        ? packData.filter(({ entry }) => entry.id !== 'set:music' || (selected === entry.id && mode !== 'missing'))
        : packData.slice(0, 1)
      response.end(JSON.stringify({ packs: entries.map(({ entry }) => entry) }))
    } else if (url.pathname === '/api/items/resource-packs/current.json') {
      response.end(JSON.stringify(packData[0]!.entry))
    } else {
      const zip = packData.find(({ entry }) => request.url === `/api/items/resource-packs/${entry.sha256}.zip`)?.zip
      if (!zip || request.headers.authorization) return response.writeHead(404).end()
      downloads++
      response.writeHead(200, { 'Content-Length': zip.length }).end(zip)
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not start')
    const origin = `http://127.0.0.1:${address.port}`
    const logger = spyLogger()
    const packs = new ResourcePacks(logger, origin)
    const list = (selected?: ResourcePackSetId) => packs.catalog('test-token', selected)
    const active = async () => {
      const [line] = (await readFile(options, 'utf8')).split('\n')
      return JSON.parse(line!.slice('resourcePacks:'.length)) as string[]
    }
    await mkdir(directory)
    await writeFile(join(directory, playerName), 'player zip')
    await writeFile(options, `resourcePacks:${JSON.stringify(['vanilla', playerId])}\nincompatibleResourcePacks:${JSON.stringify([playerId, 'file/MC World Workshop.zip'])}\n`)

    expect((await packs.catalog()).packs.map(({ id }) => id)).toEqual(['workshop'])
    expect((await list()).packs.map(({ id }) => id)).toEqual(['workshop', 'set:build'])
    await packs.prepare(gameDir, '26.3', 'set:music', list)
    expect(priorities).toEqual([null, null, 'set:music'])
    const music = (await readdir(directory)).find((name) => name !== playerName)!
    expect(await readFile(join(directory, music))).toEqual(packData[1]!.zip)
    expect(await active()).toEqual(['vanilla', playerId, `file/${music}`])
    expect(await readFile(options, 'utf8')).toContain(`incompatibleResourcePacks:${JSON.stringify([playerId])}`)
    await packs.prepare(gameDir, '26.4', 'set:music', list)
    expect(await active()).toEqual(['vanilla', playerId])

    await packs.prepare(gameDir, '26.3', 'set:build', list)
    const build = (await readdir(directory)).find((name) => name !== playerName && name !== music)!
    expect(await active()).toEqual(['vanilla', playerId, `file/${build}`])
    expect(downloads).toBe(2)

    mode = 'legacy'
    await packs.prepare(gameDir, '26.3', 'set:music', list)
    expect(await active()).toEqual(['vanilla', playerId, `file/${music}`])
    expect(downloads).toBe(2)
    expect(logger.entries.filter(({ level }) => level === 'warn')).toEqual([])

    mode = 'offline'
    const restarted = new ResourcePacks(logger, origin)
    const retryList = (selected?: ResourcePackSetId) => restarted.catalog('test-token', selected)
    await restarted.prepare(gameDir, '26.3', 'set:music', retryList)
    expect(await active()).toEqual(['vanilla', playerId, `file/${music}`])
    await restarted.prepare(gameDir, '26.4', 'set:music', retryList)
    expect(await active()).toEqual(['vanilla', playerId])
    await writeFile(join(directory, music), Buffer.alloc(packData[1]!.entry.size))
    await restarted.prepare(gameDir, '26.3', 'set:music', retryList)
    expect(await active()).toEqual(['vanilla', playerId])
    expect(downloads).toBe(2)

    mode = 'missing'
    await packs.prepare(gameDir, '26.3', 'set:music', list)
    expect(priorities.at(-1)).toBe('set:music')
    expect(await active()).toEqual(['vanilla', playerId, 'file/MC World Workshop.zip'])
    expect(logger.entries).toContainEqual({
      level: 'warn', msg: 'selected resource pack is unavailable; using Workshop', data: { id: 'set:music' },
    })
    await packs.prepare(gameDir, '26.3', 'none', list)
    expect(await active()).toEqual(['vanilla', playerId])
    expect(await readFile(join(directory, playerName), 'utf8')).toBe('player zip')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(gameDir, { recursive: true, force: true })
  }
})

it('takes the MC World packs out of options.txt when no pack is chosen, without the network, and leaves the files', async () => {
  const gameDir = await mkdtemp(join(tmpdir(), 'mcwl-no-pack-'))
  const options = join(gameDir, 'options.txt')
  const setName = 'MC World Set 11111111-1111-4111-8111-111111111111.zip'
  const zip = join(gameDir, 'resourcepacks', 'MC World Workshop.zip')
  try {
    await mkdir(join(gameDir, 'resourcepacks'))
    await writeFile(zip, 'cached archive')
    await writeFile(join(gameDir, '.mc-world-resource-packs.json'), JSON.stringify([
      { id: 'set:music', filename: setName, sha256: 'a'.repeat(64), size: 1, versions: ['26.3'] },
    ]))
    await writeFile(options, [
      'fov:0.25',
      `resourcePacks:["vanilla","file/MC World Workshop.zip","file/Player.zip","file/${setName}"]`,
      'incompatibleResourcePacks:["file/MC World Workshop.zip","file/Player.zip"]',
      'lang:ru_ru',
      '',
    ].join('\n'))
    const load = (): never => { throw new Error('no catalog request expected') }
    await new ResourcePacks(spyLogger(), 'http://127.0.0.1:9').prepare(gameDir, '26.3', 'none', load)
    expect(await readFile(options, 'utf8')).toBe([
      'fov:0.25',
      'resourcePacks:["vanilla","file/Player.zip"]',
      'incompatibleResourcePacks:["file/Player.zip"]',
      'lang:ru_ru',
      '',
    ].join('\n'))
    expect(await readFile(zip, 'utf8')).toBe('cached archive')
  } finally {
    await rm(gameDir, { recursive: true, force: true })
  }
})
