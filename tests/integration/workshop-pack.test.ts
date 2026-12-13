import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WorkshopPack } from '../../src/adapters/minecraft/workshopPack'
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
    const pack = new WorkshopPack(spyLogger(), `http://127.0.0.1:${address.port}`)
    await writeFile(options, playerOptions)
    await pack.prepare(gameDir, '26.3', true)
    expect(await readFile(options, 'utf8')).toBe(enabledOptions)
    expect(await readFile(zip)).toEqual(bytes)
    expect(downloads).toBeGreaterThan(0)
    const firstDownloads = downloads
    await pack.prepare(gameDir, '26.4', true)
    expect(manifests).toBe(2)
    expect(downloads).toBe(firstDownloads)

    bytes = Buffer.from('updated archive')
    await pack.prepare(gameDir, '26.4', true)
    expect(await readFile(zip)).toEqual(bytes)
    expect(downloads).toBeGreaterThan(firstDownloads)
    available = false
    await pack.prepare(gameDir, '26.4', true)
    expect(await readFile(options, 'utf8')).toBe(enabledOptions)
    expect(await readFile(zip)).toEqual(bytes)

    await pack.prepare(gameDir, '1.21.1', true)
    expect(await readFile(options, 'utf8')).toBe(playerOptions)
    await pack.prepare(gameDir, '26.4', true)
    await pack.prepare(gameDir, '26.4', false)
    expect(await readFile(options, 'utf8')).toBe(playerOptions)
    expect(manifests).toBe(5)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(gameDir, { recursive: true, force: true })
  }
})
