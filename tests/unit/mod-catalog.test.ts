import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IRIS_ID, ModCatalog } from '@adapters/minecraft/modCatalog'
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
    expect(await catalog.search({ kind: 'mod', query: 'Sodium', version, offset: 0 })).toMatchObject({ items: [{ id: 'Addon' }], next: null })
    await expect(catalog.change(game, { kind: 'mod', version, id: 'Addon', action: 'install' })).resolves.toMatchObject({
      items: [{ id: 'Addon', enabled: true }, { id: 'Sodium', enabled: true }],
    })
    await expect(catalog.change(game, { kind: 'mod', version, id: 'Sodium', action: 'remove' })).rejects.toMatchObject({ code: 'MOD_DEPENDENCY' })
    const profile = await catalog.prepare(game, version)
    expect(profile?.fabricId).toMatch(/fabric-loader-.+-1\.21\.1/)
    const args = await readFile(profile!.modsFile, 'utf8')
    expect(args.trim().split('\n').map((file) => file.split(/[\\/]/).at(-1))).toEqual(['Addon1.jar', 'Exact.jar'])
    expect(await catalog.prepare(join(root, 'other'), version)).toBeUndefined()
    expect(await catalog.prepare(game, '1.21.11')).toBeUndefined()
    await catalog.change(game, { kind: 'mod', version, id: 'Addon', action: 'disable' })
    await catalog.change(game, { kind: 'mod', version, id: 'Sodium', action: 'disable' })
    expect(await catalog.prepare(game, version)).toBeUndefined()
    fetch.mockClear()
    const reopened = new ModCatalog(root, new Modrinth(fetch))
    await expect(reopened.change(game, { kind: 'mod', version, id: 'Addon', action: 'enable' })).resolves.toMatchObject({
      items: [{ id: 'Addon', enabled: true }, { id: 'Sodium', enabled: true }],
    })
    expect(fetch).not.toHaveBeenCalled()
    await reopened.change(game, { kind: 'mod', version, id: 'Addon', action: 'remove' })
    const files = await readdir(root, { recursive: true })
    expect(files.some((file) => file.endsWith('Addon1.jar'))).toBe(false)
    expect(files.some((file) => file.endsWith('Exact.jar'))).toBe(true)
  })

  it('leaves neither installed entries nor partially installed jars after a corrupt dependency download', async () => {
    const { catalog, game } = fixture('/Exact.jar')
    await expect(catalog.change(game, { kind: 'mod', version, id: 'Addon', action: 'install' })).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })
    expect(await catalog.list(game, version)).toEqual({ supported: true, items: [], shaders: [], resourcepacks: [] })
    expect((await readdir(root, { recursive: true })).some((file) => /\.jar|\.tmp/.test(file))).toBe(false)
  })

  it('opens project metadata with CDN gallery images and checks compatibility against the available file', async () => {
    const source = new Modrinth(async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/version')) return Response.json([
        { ...versionData('Addon', 'Addon1'), loaders: ['forge'] },
      ])
      return Response.json({
        ...project, body: '# What it does', categories: ['utility', 'optimization'],
        additional_categories: ['utility'], game_versions: [version],
        gallery: [{ url: 'https://cdn.modrinth.com/valid.png' }, { url: 'https://example.test/untrusted.png' }],
      })
    })
    expect(await source.details({ id: 'Addon', kind: 'mod', version })).toEqual({
      body: '# What it does', categories: ['utility', 'optimization'], downloads: 123,
      gallery: [{ url: 'https://cdn.modrinth.com/valid.png', title: null }],
      supportedVersions: [version], compatible: false, url: 'https://modrinth.com/mod/Addon',
    })
  })
})

describe('Modrinth shader catalog', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'mcwl-shaders-')) })
  afterEach(async () => { await rm(root, { force: true, recursive: true }) })

  const zip = Buffer.from('shader pack fixture')
  const zipHash = createHash('sha512').update(zip).digest('hex')
  const iris = { ...project, title: 'Iris' }
  const sodium = { ...project, title: 'Sodium' }
  const shader = { ...project, title: 'Complementary' }
  const data = (projectId: string, versionId: string, loaders: string[], extension: string, deps: unknown[] = []) => ({
    id: versionId, project_id: projectId, version_number: '1.0', version_type: 'release', date_published: '2026-12-01T10:00:00Z',
    game_versions: [version], loaders, dependencies: deps,
    files: [{
      url: `https://cdn.modrinth.com/${versionId}.${extension}`, filename: `${versionId}.${extension}`, primary: true,
      size: extension === 'zip' ? zip.length : jar.length, hashes: { sha512: extension === 'zip' ? zipHash : sha512 },
    }],
  })

  function fixture() {
    const fetch = vi.fn(async (value: string | URL | Request) => {
      const url = new URL(String(value))
      if (url.pathname === '/v2/search') {
        expect(JSON.parse(url.searchParams.get('facets')!)).toEqual([['project_type:shader'], ['categories:iris'], ['versions:1.21.1']])
        return Response.json({ hits: [{ ...shader, project_id: 'Shader' }], total_hits: 1 })
      }
      if (url.pathname === '/v2/project/Shader/version') {
        expect(JSON.parse(url.searchParams.get('loaders')!)).toEqual(['iris'])
        return Response.json([data('Shader', 'Pack1', ['iris'], 'zip')])
      }
      if (url.pathname === `/v2/project/${IRIS_ID}/version`) {
        return Response.json([data(IRIS_ID, 'Iris1', ['fabric'], 'jar', [{ project_id: 'Sodium', dependency_type: 'required' }])])
      }
      if (url.pathname === '/v2/project/Sodium/version') return Response.json([data('Sodium', 'Sodium1', ['fabric'], 'jar')])
      if (url.pathname === '/v2/project/Shader') return Response.json(shader)
      if (url.pathname === `/v2/project/${IRIS_ID}`) return Response.json(iris)
      if (url.pathname === '/v2/project/Sodium') return Response.json(sodium)
      if (url.hostname === 'cdn.modrinth.com') return new Response(url.pathname.endsWith('.zip') ? zip : jar)
      throw new Error(`Unexpected request for ${url.href}`)
    })
    return { catalog: new ModCatalog(join(root, 'data'), new Modrinth(fetch)), game: join(root, 'game') }
  }

  it('installs a shader into shaderpacks with Iris and Sodium, selects it, and removes it again', async () => {
    const { catalog, game } = fixture()
    expect(await catalog.search({ kind: 'shader', query: 'Comp', version, offset: 0 })).toMatchObject({ items: [{ id: 'Shader' }] })
    await mkdir(join(game, 'config'), { recursive: true })
    await writeFile(join(game, 'config', 'iris.properties'), '#Iris\nenableShaders=false\nmaxShadowRenderDistance=32\n')
    const list = await catalog.change(game, { kind: 'shader', version, id: 'Shader', action: 'install' })
    expect(list.shaders).toMatchObject([{ id: 'Shader', title: 'Complementary', enabled: true }])
    expect(list.items.map((item) => item.title).sort()).toEqual(['Iris', 'Sodium'])
    expect(await readFile(join(game, 'shaderpacks', 'Pack1.zip'))).toEqual(zip)
    expect(await readFile(join(game, 'config', 'iris.properties'), 'utf8')).toBe('#Iris\nenableShaders=true\nmaxShadowRenderDistance=32\nshaderPack=Pack1.zip\n')
    expect((await catalog.prepare(game, version))?.fabricId).toBeTruthy()
    const after = await catalog.change(game, { kind: 'shader', version, id: 'Shader', action: 'remove' })
    expect(after.shaders).toEqual([])
    expect(await readdir(join(game, 'shaderpacks'))).toEqual([])
    expect(await readFile(join(game, 'config', 'iris.properties'), 'utf8')).not.toContain('shaderPack')
  })

  it('keeps a shader pack the player added themselves under the same name', async () => {
    const { catalog, game } = fixture()
    await mkdir(join(game, 'shaderpacks'), { recursive: true })
    await writeFile(join(game, 'shaderpacks', 'Pack1.zip'), 'mine')
    await catalog.change(game, { kind: 'shader', version, id: 'Shader', action: 'install' })
    await catalog.change(game, { kind: 'shader', version, id: 'Shader', action: 'remove' })
    expect(await readdir(join(game, 'shaderpacks'))).toEqual(['Pack1.zip'])
    expect(await readFile(join(game, 'shaderpacks', 'Pack1.zip'), 'utf8')).toBe('mine')
  })
})

describe('Modrinth resource pack catalog', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'mcwl-packs-')) })
  afterEach(async () => { await rm(root, { force: true, recursive: true }) })

  const zip = Buffer.from('resource pack fixture')
  const zipHash = createHash('sha512').update(zip).digest('hex')
  // Not a Fabric profile: resource packs work on a vanilla version that has no mod support.
  const plain = '1.20.4'
  const pack = { ...project, title: 'Faithful' }
  const data = {
    id: 'Pack1', project_id: 'Pack', version_number: '1.0', version_type: 'release', date_published: '2026-12-01T10:00:00Z',
    game_versions: [plain], loaders: ['minecraft'], dependencies: [],
    files: [{ url: 'https://cdn.modrinth.com/Pack1.zip', filename: 'Faithful 32x.zip', primary: true, size: zip.length, hashes: { sha512: zipHash } }],
  }

  function fixture() {
    const fetch = vi.fn(async (value: string | URL | Request) => {
      const url = new URL(String(value))
      if (url.pathname === '/v2/search') {
        expect(JSON.parse(url.searchParams.get('facets')!)).toEqual([['project_type:resourcepack'], [`versions:${plain}`]])
        return Response.json({ hits: [{ ...pack, project_id: 'Pack' }], total_hits: 1 })
      }
      if (url.pathname === '/v2/project/Pack/version') {
        expect(url.searchParams.has('loaders')).toBe(false)
        expect(JSON.parse(url.searchParams.get('game_versions')!)).toEqual([plain])
        return Response.json([data])
      }
      if (url.pathname === '/v2/project/Pack') return Response.json(pack)
      if (url.hostname === 'cdn.modrinth.com') return new Response(zip)
      throw new Error(`Unexpected request for ${url.href}`)
    })
    return { catalog: new ModCatalog(join(root, 'data'), new Modrinth(fetch)), game: join(root, 'game') }
  }
  const request = (action: 'install' | 'remove') => ({ kind: 'resourcepack' as const, version: plain, id: 'Pack', action })

  it('installs on a version without Fabric, enables it next to the packs already on, and removes only itself', async () => {
    const { catalog, game } = fixture()
    expect(await catalog.search({ kind: 'resourcepack', query: 'Faith', version: plain, offset: 0 })).toMatchObject({ items: [{ id: 'Pack' }] })
    await mkdir(game, { recursive: true })
    await writeFile(join(game, 'options.txt'), 'lang:ru_ru\nresourcePacks:["vanilla","file/Mine.zip"]\nincompatibleResourcePacks:["file/Faithful 32x.zip"]\n')
    const list = await catalog.change(game, request('install'))
    expect(list.resourcepacks).toMatchObject([{ id: 'Pack', title: 'Faithful', enabled: true }])
    expect(list.items).toEqual([])
    expect(await readFile(join(game, 'resourcepacks', 'Faithful 32x.zip'))).toEqual(zip)
    expect(await readFile(join(game, 'options.txt'), 'utf8')).toBe(
      'lang:ru_ru\nresourcePacks:["vanilla","file/Mine.zip","file/Faithful 32x.zip"]\nincompatibleResourcePacks:[]\n')
    expect((await catalog.change(game, request('install'))).resourcepacks).toHaveLength(1)
    expect((await readFile(join(game, 'options.txt'), 'utf8')).match(/Faithful/g)).toHaveLength(1)
    expect(await catalog.prepare(game, plain)).toBeUndefined()
    const after = await catalog.change(game, request('remove'))
    expect(after.resourcepacks).toEqual([])
    expect(await readdir(join(game, 'resourcepacks'))).toEqual([])
    expect(await readFile(join(game, 'options.txt'), 'utf8')).toBe('lang:ru_ru\nresourcePacks:["vanilla","file/Mine.zip"]\nincompatibleResourcePacks:[]\n')
  })

  it('leaves the Workshop pack and a missing or unreadable options.txt alone', async () => {
    const { catalog, game } = fixture()
    await catalog.change(game, request('install'))
    expect(await readFile(join(game, 'options.txt'), 'utf8')).toBe('resourcePacks:["file/Faithful 32x.zip"]\n')
    await catalog.change(game, request('remove'))
    await writeFile(join(game, 'options.txt'), 'resourcePacks:not json\n')
    await expect(catalog.change(game, request('install'))).resolves.toMatchObject({ resourcepacks: [{ id: 'Pack' }] })
    expect(await readFile(join(game, 'options.txt'), 'utf8')).toBe('resourcePacks:not json\n')
  })
})
