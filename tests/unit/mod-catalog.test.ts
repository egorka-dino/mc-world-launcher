import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModCatalog } from '@adapters/minecraft/modCatalog'
import { Modrinth } from '@adapters/minecraft/modrinth'

const version = '1.21.1'
const jar = Buffer.from('mod file fixture')
const sha512 = createHash('sha512').update(jar).digest('hex')
const project = { title: 'Sodium add-on', description: 'Mod description', downloads: 123, icon_url: null }
const sodium = { ...project, title: 'Sodium' }
const versionData = (projectId: string, versionId: string) => ({
  id: versionId, project_id: projectId, version_number: '1.0',
  version_type: 'release', date_published: '2026-12-01T10:00:00Z',
  game_versions: [version], loaders: ['fabric'],
  dependencies: projectId === 'Addon' ? [{ project_id: 'Sodium', version_id: 'Exact', dependency_type: 'required' }] : [],
  files: [{
    url: `https://cdn.modrinth.com/${versionId}.jar`, filename: `${versionId}.jar`, size: jar.length, primary: true, hashes: { sha512 },
  }],
})

describe('Modrinth mod catalog', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'mcwl-mods-')) })
  afterEach(async () => { await rm(root, { force: true, recursive: true }) })

  function fixture(broken?: string) {
    const fetch = vi.fn(async (value: string | URL | Request) => {
      const url = new URL(String(value))
      if (url.pathname === '/v2/search') {
        expect(JSON.parse(url.searchParams.get('facets')!)).toEqual([
          ['project_type:mod'], ['categories:fabric'], ['versions:1.21.1'], ['client_side!=unsupported'],
        ])
        return Response.json({ hits: [{ ...project, project_id: 'Addon' }], total_hits: 1 })
      }
      if (url.pathname === '/v2/project/Addon/version') {
        expect(JSON.parse(url.searchParams.get('loaders')!)).toEqual(['fabric'])
        expect(JSON.parse(url.searchParams.get('game_versions')!)).toEqual([version])
        return Response.json([versionData('Addon', 'Addon1')])
      }
      if (url.pathname === '/v2/version/Exact') return Response.json(versionData('Sodium', 'Exact'))
      if (url.pathname === '/v2/project/Addon') return Response.json(project)
      if (url.pathname === '/v2/project/Sodium') return Response.json(sodium)
      if (url.hostname === 'cdn.modrinth.com') return new Response(url.pathname === broken ? Buffer.alloc(jar.length) : jar)
      throw new Error(`Unexpected request for ${url.href}`)
    })
    return { catalog: new ModCatalog(root, new Modrinth(fetch)), fetch, game: join(root, 'test game') }
  }

  it('installs an exact required dependency, isolates launch by version and folder, and protects enabled dependants', async () => {
    const { catalog, fetch, game } = fixture()
    expect(await catalog.search({ query: 'Sodium', version, offset: 0 })).toMatchObject({ items: [{ id: 'Addon' }], next: null })
    await expect(catalog.change(game, { version, id: 'Addon', action: 'install' })).resolves.toMatchObject({
      items: [{ id: 'Addon', enabled: true }, { id: 'Sodium', enabled: true }],
    })
    await expect(catalog.change(game, { version, id: 'Sodium', action: 'remove' })).rejects.toMatchObject({ code: 'MOD_DEPENDENCY' })
    const profile = await catalog.prepare(game, version)
    expect(profile?.fabricId).toMatch(/fabric-loader-.+-1\.21\.1/)
    const args = await readFile(profile!.modsFile, 'utf8')
    expect(args.trim().split('\n').map((file) => file.split(/[\\/]/).at(-1))).toEqual(['Addon1.jar', 'Exact.jar'])
    expect(await catalog.prepare(join(root, 'other'), version)).toBeUndefined()
    expect(await catalog.prepare(game, '1.21.11')).toBeUndefined()
    await catalog.change(game, { version, id: 'Addon', action: 'disable' })
    await catalog.change(game, { version, id: 'Sodium', action: 'disable' })
    expect(await catalog.prepare(game, version)).toBeUndefined()
    fetch.mockClear()
    const reopened = new ModCatalog(root, new Modrinth(fetch))
    await expect(reopened.change(game, { version, id: 'Addon', action: 'enable' })).resolves.toMatchObject({
      items: [{ id: 'Addon', enabled: true }, { id: 'Sodium', enabled: true }],
    })
    expect(fetch).not.toHaveBeenCalled()
    await reopened.change(game, { version, id: 'Addon', action: 'remove' })
    const files = await readdir(root, { recursive: true })
    expect(files.some((file) => file.endsWith('Addon1.jar'))).toBe(false)
    expect(files.some((file) => file.endsWith('Exact.jar'))).toBe(true)
  })

  it('leaves neither installed entries nor partially installed jars after a corrupt dependency download', async () => {
    const { catalog, game } = fixture('/Exact.jar')
    await expect(catalog.change(game, { version, id: 'Addon', action: 'install' })).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })
    expect(await catalog.list(game, version)).toEqual({ supported: true, items: [] })
    expect((await readdir(root, { recursive: true })).some((file) => /\.jar|\.tmp/.test(file))).toBe(false)
  })
})
