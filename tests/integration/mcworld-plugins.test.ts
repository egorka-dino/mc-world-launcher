import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountStore } from '../../src/adapters/accounts/accountStore'
import { McWorldApi } from '../../src/adapters/accounts/mcWorld'
import { ConfigFiles } from '../../src/adapters/config/configFiles'
import { ServerAddons } from '../../src/adapters/hosting/serverAddons'
import { downloadRelease } from '../../src/adapters/http/githubRelease'
import { ModCatalog } from '../../src/adapters/minecraft/modCatalog'
import { Modrinth } from '../../src/adapters/minecraft/modrinth'
import type { AddonServer } from '../../src/core/services/Addons'
import { McWorldAccounts } from '../../src/core/services/McWorldAccounts'
import { PluginService } from '../../src/core/services/PluginService'
import type { AddonKind } from '../../src/shared/mods'
import { isReleaseFile } from '../../src/shared/plugins'
import { modJar, pluginJar } from '../helpers/jars'
import { releaseUrl, sha256 } from '../helpers/pluginSite'
import { startWardrobeMock } from '../helpers/wardrobeMockServer'

const VERSION = '26.3', ALEX = 'mock-alex', STORAGE = 'https://release-assets.githubusercontent.com/x?sig=secret'
const API_JAR = modJar('fabric-api')
let mock: Awaited<ReturnType<typeof startWardrobeMock>>, root: string
beforeEach(async () => {
  mock = await startWardrobeMock()
  mock.plugins.enable(ALEX, true)
  root = await mkdtemp(join(tmpdir(), 'mcwl-plugins-'))
})
afterEach(async () => {
  await mock.close()
  await rm(root, { recursive: true, force: true })
})

/** Modrinth with one project, `fabric-api` with the id `P7dR8mSH`. */
const modrinth = () => new Modrinth(async (input) => {
  const url = new URL(String(input)), id = 'P7dR8mSH'
  if (url.hostname === 'cdn.modrinth.com') return new Response(API_JAR)
  if (/^\/v2\/project\/(?:fabric-api|P7dR8mSH)$/.test(url.pathname)) return Response.json({ id, title: 'Fabric API', description: 'API', downloads: 1, icon_url: null })
  if (url.pathname === `/v2/project/${id}/version`) return Response.json([{
    id: 'Fapi1', project_id: id, version_number: '1.0', version_type: 'release', date_published: '2026-12-01T10:00:00Z', game_versions: [VERSION], loaders: ['fabric'], dependencies: [],
    files: [{ url: 'https://cdn.modrinth.com/fapi.jar', filename: 'fapi.jar', size: API_JAR.length, primary: true, hashes: { sha512: createHash('sha512').update(API_JAR).digest('hex') } }],
  }])
  return new Response(null, { status: 404 })
})

async function launcher(signIn = true) {
  const secrets = { available: async () => true, encrypt: async (s: string) => Buffer.from(s), decrypt: async (b: Buffer) => b.toString() }
  const api = new McWorldApi(async (url) => { await (await fetch(url)).body?.cancel() }, fetch, mock.origin)
  const accounts = new McWorldAccounts(new AccountStore(join(root, 'accounts.json'), secrets), api, () => undefined)
  if (signIn) await accounts.signIn(null)
  const log: string[] = [], write = (message: string, more?: unknown) => void log.push(message + JSON.stringify(more ?? ''))
  const asked: { url: string; headers: string }[] = []
  /** GitHub: sends to its storage, which gives the file. */
  const github = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    asked.push({ url, headers: JSON.stringify(init?.headers ?? {}) })
    if (url.startsWith(STORAGE)) return new Response(mock.plugins.files.get(decodeURIComponent(url.split('&of=')[1]!)))
    return new Response(null, { status: 302, headers: { Location: `${STORAGE}&of=${encodeURIComponent(url)}` } })
  })
  const plugins = new PluginService({ accounts, api, logger: { info: write, warn: write, error: write }, download: (file, to) => downloadRelease(github as typeof fetch, file, to) })
  return { accounts, plugins, github, asked, log }
}
const GAME = { kind: 'mod', version: VERSION } as const, NEEDS_API = [{ source: 'modrinth', project: 'fabric-api', required: true }]

describe('who sees the MC World catalog', () => {
  beforeEach(() => mock.plugins.add({ slug: 'spark', side: 'both', requirements: ['Ключ'] }, modJar('spark'), { version: '0.1.0' }))

  it('an account with the feature sees pictures with a key and no addresses of files', async () => {
    const { plugins, log } = await launcher(), [spark, ...rest] = (await plugins.list(GAME))!
    expect(rest).toEqual([])
    expect(spark).toMatchObject({ id: 'mcw:spark', side: 'both', cover: null, requirements: ['Ключ'], versions: [{ version: '0.1.0' }], gallery: [{ alt: 'Снимок' }] })
    expect((await fetch(spark!.icon!)).headers.get('content-type')).toBe('image/png')
    expect(JSON.stringify(spark)).not.toMatch(/releases|sha256/)
    expect(log).toEqual([])
    mock.plugins.enable(ALEX, false)
    expect((await fetch(spark!.icon!)).status).toBe(404)
  })

  it('nobody else: no sign-in, no feature, another account, a failure of the site, no network', async () => {
    expect(await (await launcher(false)).plugins.list(GAME)).toBeNull()
    const { plugins, accounts, log } = await launcher()
    mock.plugins.broken = true
    expect(await plugins.list(GAME)).toBeNull()
    mock.plugins.broken = false
    mock.plugins.enable(ALEX, false)
    expect(await plugins.list(GAME)).toBeNull()
    await expect(plugins.find('spark', 'mod', VERSION)).rejects.toMatchObject({ code: 'MOD_UNAVAILABLE' })
    mock.plugins.enable(ALEX, true)
    mock.config.subject = 'mock-sasha'
    await accounts.signIn(null)
    expect(await plugins.list(GAME)).toBeNull()
    accounts.select(accounts.summaries().find(({ nickname }) => nickname === 'Alex_99')!.id)
    expect(await plugins.list(GAME)).toHaveLength(1)
    await mock.close()
    expect(await plugins.list(GAME)).toBeNull()
    expect(log.join()).not.toMatch(/ticket|http/)
    // afterEach closes it again.
    mock = await startWardrobeMock()
  })

  it('broken and unknown records are skipped, unknown fields do no harm', async () => {
    const jar = modJar('x'), url = releaseUrl('x', 'v1', 'x.jar')
    const file = { name: 'x.jar', url, sha256: sha256(jar), size: jar.length }
    mock.plugins.plugins.push(null, 7, { slug: '../up' }, { slug: 'future', name: 'Будущее', side: 'moon', loader: 'fabric', versions: [] })
    mock.plugins.add({ slug: 'other', color: 'red', icon: 'https://evil.example/a.png', repository: 'javascript:1', gallery: [{ url: 'https://evil.example/b.png' }] }, jar, { version: '3', later: true })
    for (const bad of [
      { file: { ...file, url: url.replace('egorka-dino', 'somebody') } }, { file: { ...file, sha256: undefined } }, { file: { ...file, size: 0 } },
      { file: { ...file, name: '../x.jar' } }, { dependencies: [{ source: 'curseforge', project: 'x', required: true }] }, { publishedAt: 'скоро' },
    ]) mock.plugins.add({ slug: 'other' }, jar, { version: '9', ...bad })
    mock.plugins.add({ slug: 'paper-one', side: 'server', loader: 'paper' }, pluginJar('One'), { version: '1' })
    const { plugins } = await launcher()
    const names = async (kind: 'mod' | AddonKind) => (await plugins.list({ kind, version: VERSION }))!.map(({ id, versions }) => `${id} ${versions.map(({ version }) => version).join()}`)
    expect(await names('mod')).toEqual(['mcw:spark 0.1.0', 'mcw:other 3'])
    expect([await names('server-mod'), await names('plugin')]).toEqual([['mcw:spark 0.1.0'], ['mcw:paper-one 1']])
    expect((await plugins.list(GAME))![1]).toMatchObject({ icon: null, gallery: [], repository: null })
    expect(await plugins.list({ kind: 'mod', version: '26.2' })).toEqual([])
  })
})

describe('files of releases', () => {
  const jar = Buffer.from('jar'), file = { name: 'a.jar', url: releaseUrl('a', 'v1', 'a.jar'), sha256: sha256(jar), size: 3 }
  const load = (answers: Response[], more = {}) => downloadRelease((async () => answers.shift()!) as typeof fetch, { ...file, ...more }, join(root, 'a.jar'))
  const to = (Location: string) => new Response(null, { status: 302, headers: { Location } })

  it('only the allowed owner, only a release, only that very address', () => {
    expect([isReleaseFile(file.url), isReleaseFile(releaseUrl('a.b', 'v1+26.3', 'a.jar'))]).toEqual([true, true])
    for (const bad of [
      file.url.replace('https', 'http'), file.url.replace('egorka-dino', 'evil'), file.url.replace('github.com', 'github.com.evil.example'), `${file.url}?x=1`,
      file.url.replace('/v1/', '/../../../../evil/r/releases/download/v1/'), file.url.replace('/v1/', '/%2e%2e/'), 'https://github.com/egorka-dino/a/raw/main/a.jar', file.url.replace('.jar', '.exe'),
      file.url.replace('https://', 'https://me@'),
    ]) expect(isReleaseFile(bad), bad).toBe(false)
  })

  it('takes the file from the storage of GitHub and counts its hash', async () => {
    expect(await load([to(STORAGE), new Response(jar)])).toBe(createHash('sha512').update(jar).digest('hex'))
    expect(await readFile(join(root, 'a.jar'), 'utf8')).toBe('jar')
  })

  it.each([
    ['another site', [to('https://evil.example/a.jar')], 'DOWNLOAD_FAILED'], ['no encryption', [to(STORAGE.replace('https', 'http'))], 'DOWNLOAD_FAILED'],
    ['a circle', [to(STORAGE), to(STORAGE), to(STORAGE), to(STORAGE), to(STORAGE)], 'DOWNLOAD_FAILED'], ['nothing there', [new Response(null, { status: 404 })], 'DOWNLOAD_FAILED'],
    ['other bytes', [new Response('raj')], 'CHECKSUM_MISMATCH'], ['too much', [new Response('jarjar')], 'CHECKSUM_MISMATCH'], ['too little', [new Response('ja')], 'CHECKSUM_MISMATCH'],
  ])('refuses: %s', async (_name, answers, code) => {
    await expect(load(answers)).rejects.toSatisfy((e: { code: string; details?: string }) => e.code === code && !e.details?.includes('sig'))
  })
})

describe('in the game', () => {
  async function game() {
    const l = await launcher(), dir = join(root, 'game'), catalog = new ModCatalog(join(root, 'mods'), modrinth(), l.plugins)
    await mkdir(dir)
    return {
      ...l, dir, catalog,
      act: async (action: 'install' | 'enable' | 'disable' | 'remove', id = 'mcw:spark') =>
        (await catalog.change(dir, { kind: 'mod', version: VERSION, id, action })).items.map(({ id, version, enabled }) => `${id} ${version}${enabled ? '' : ' off'}`),
      jars: async () => (await readdir(join(root, 'mods'), { recursive: true })).filter((name) => /\.jar|\.tmp/.test(name)).length,
    }
  }
  const config = [
    { path: 'config/spark.yaml', format: 'yaml', title: 'Настройки Огонька', fields: [{ key: 'key', type: 'secret', label: 'Ключ' }, { key: 'limits.day', type: 'number', label: 'В день', default: 1, min: 0, max: 20 }] },
    { path: '../options.txt', format: 'yaml', title: 'Чужое' },
  ]

  it('installs with what it needs, gives the schema to the editor, updates, turns off and removes', async () => {
    mock.plugins.add({ slug: 'spark' }, modJar('spark'), { version: '0.1.0', dependencies: NEEDS_API, config })
    const m = await game()
    expect(await m.act('install')).toEqual(['mcw:spark 0.1.0', 'P7dR8mSH 1.0'])
    // The key of the account goes only to the site.
    expect(m.asked.map(({ url, headers }) => [new URL(url).hostname, headers])).toEqual([['github.com', '{}'], ['release-assets.githubusercontent.com', '{}']])
    const paths = (await readFile((await m.catalog.prepare(m.dir, VERSION))!.modsFile, 'utf8')).trim().split('\n')
    expect(await readFile(paths[0]!)).toEqual(modJar('spark'))
    await expect(m.act('disable', 'P7dR8mSH')).rejects.toMatchObject({ code: 'MOD_DEPENDENCY', params: { name: 'spark' } })

    const files = new ConfigFiles(join(root, 'previous')), place = async () => ({ dir: m.dir, base: 'config' as const, owners: await m.catalog.owners(m.dir, VERSION) })
    expect(await files.list(await place())).toEqual([{ path: 'config/spark.yaml', title: 'Настройки Огонька', owner: 'mcw:spark', exists: false }])
    expect((await place()).owners[0]?.files).toEqual([expect.objectContaining({ fields: [expect.objectContaining({ type: 'secret' }), expect.objectContaining({ key: 'limits.day', max: 20 })] })])
    // No picture and no key of it on the disk.
    const installed = (await readdir(join(root, 'mods'), { recursive: true })).find((name) => name.endsWith('installed.json'))!
    expect(await readFile(join(root, 'mods', installed), 'utf8')).not.toMatch(/ticket|images/)

    mock.plugins.add({ slug: 'spark' }, modJar('spark', { version: '2' }), { version: '0.2.0', publishedAt: '2026-12-25T10:00:00Z', dependencies: NEEDS_API })
    expect(await m.act('install')).toEqual(['mcw:spark 0.2.0', 'P7dR8mSH 1.0'])
    expect(await m.jars()).toBe(2)
    // Nothing newer: nothing is downloaded again.
    m.github.mockClear()
    await m.act('install')
    expect(m.github).not.toHaveBeenCalled()

    await m.act('disable')
    mock.plugins.add({ slug: 'spark' }, modJar('spark', { version: '3' }), { version: '0.3.0', publishedAt: '2026-12-26T10:00:00Z', dependencies: NEEDS_API })
    expect(await m.act('install')).toEqual(['mcw:spark 0.3.0 off', 'P7dR8mSH 1.0'])
    // Without the feature and the network everything installed still works.
    mock.plugins.enable(ALEX, false)
    expect(await m.act('enable')).toEqual(['mcw:spark 0.3.0', 'P7dR8mSH 1.0'])
    await expect(m.act('install')).rejects.toMatchObject({ code: 'MOD_UNAVAILABLE' })
    expect(await m.catalog.prepare(m.dir, VERSION)).toBeTruthy()
    expect(await m.act('remove')).toEqual(['P7dR8mSH 1.0'])
    expect(await m.jars()).toBe(1)
  })

  it.each([
    ['another file on GitHub', 'CHECKSUM_MISMATCH', () => mock.plugins.files.set(releaseUrl('spark', 'v2', 'spark-2.jar'), modJar('spork'))],
    ['not a mod', 'MOD_UNAVAILABLE', () => undefined],
    ['no such dependency', 'DOWNLOAD_FAILED', () => undefined],
  ])('a failed update leaves the earlier version whole: %s', async (name, code, spoil) => {
    mock.plugins.add({ slug: 'spark' }, modJar('spark'), { version: '1' })
    const m = await game()
    await m.act('install')
    const later = { version: '2', publishedAt: '2026-12-27T10:00:00Z' }
    if (name === 'no such dependency') mock.plugins.add({ slug: 'spark' }, modJar('spark', { version: '2' }), { ...later, dependencies: [{ source: 'modrinth', project: 'nothing', required: true }] })
    else mock.plugins.add({ slug: 'spark' }, name === 'not a mod' ? Buffer.from('text') : modJar('spark', { version: '2' }), later)
    spoil()
    await expect(m.act('install')).rejects.toMatchObject({ code })
    expect((await m.catalog.list(m.dir, VERSION)).items).toMatchObject([{ version: '1' }])
    expect([await m.jars(), Boolean(await m.catalog.prepare(m.dir, VERSION))]).toEqual([1, true])
  })
})

describe('updates by themselves, through the real sign-in, catalog and download', () => {
  const next = (version: string, day: number) => mock.plugins.add({ slug: 'spark', side: 'both' }, modJar('spark', { version }), { version, publishedAt: `2026-12-${day}T10:00:00Z` })

  it('in the game and on a server; a spoiled file, no access, no sign-in and no network leave what is there', async () => {
    next('1', 20)
    const l = await launcher(), dir = join(root, 'game'), catalog = new ModCatalog(join(root, 'mods'), modrinth(), l.plugins)
    const addons = new ServerAddons(modrinth(), 50, l.plugins), at: AddonServer = { dir: join(root, 'srv'), version: VERSION, kind: 'server-mod', mobs: false }
    await Promise.all([mkdir(dir), mkdir(at.dir)])
    await catalog.change(dir, { kind: 'mod', version: VERSION, id: 'mcw:spark', action: 'install' })
    await addons.change(at, { action: 'install', project: 'mcw:spark' }, () => true)
    const failed: unknown[] = [], watch = { progress: () => undefined, failed: (_id: string, e: unknown) => void failed.push((e as { code?: string }).code) }
    const update = async () => {
      failed.length = 0
      await Promise.all([catalog.update(dir, VERSION, watch), addons.update(at, watch)])
      expect(await catalog.prepare(dir, VERSION)).toBeTruthy()
      return [(await catalog.list(dir, VERSION)).items[0]!.version, (await readdir(join(at.dir, 'mods'))).join()]
    }
    next('2', 21)
    expect([await update(), failed]).toEqual([['2', 'spark-2.jar'], []])
    next('3', 22)
    const url = releaseUrl('spark', 'v3', 'spark-3.jar'), good = mock.plugins.files.get(url)!
    mock.plugins.files.set(url, modJar('spark', { version: '4' }))
    expect([await update(), failed]).toEqual([['2', 'spark-2.jar'], ['CHECKSUM_MISMATCH', 'CHECKSUM_MISMATCH']])
    mock.plugins.files.set(url, good)
    mock.plugins.enable(ALEX, false)
    expect(await update()).toEqual(['2', 'spark-2.jar'])
    mock.plugins.enable(ALEX, true)
    const { origin } = mock
    await mock.close()
    expect(await update()).toEqual(['2', 'spark-2.jar'])
    expect([failed.length, origin.startsWith('http://127.0.0.1')]).toEqual([2, true])
    mock = await startWardrobeMock()
    const out = await launcher(false), alone = new ModCatalog(join(root, 'mods'), modrinth(), out.plugins)
    await alone.update(dir, VERSION, watch)
    expect((await alone.list(dir, VERSION)).items[0]!.version).toBe('2')
  })
})

describe('on an own server', () => {
  async function server(kind: AddonKind = 'server-mod') {
    const l = await launcher(), addons = new ServerAddons(modrinth(), 50, l.plugins), at: AddonServer = { dir: join(root, 'srv'), version: VERSION, kind, mobs: false }
    await mkdir(at.dir)
    let idle = true
    return {
      ...l, addons, at,
      work: (on: boolean) => { idle = !on },
      install: () => addons.change(at, { action: 'install', project: 'mcw:spark' }, () => idle),
      act: (action: 'enable' | 'disable' | 'remove', file: string) => addons.change(at, { action, file }, () => idle),
      files: async () => (await readdir(join(at.dir, kind === 'plugin' ? 'plugins' : 'mods'))).sort(),
      list: async () => (await addons.list(at)).map((a) => `${a.file} ${a.source}${a.friends ? ' friends' : ''}${a.enabled ? '' : ' off'}`).sort(),
    }
  }
  const newer = (version: string, day: number) => mock.plugins.add({ slug: 'spark' }, modJar('spark', { version }), { version, publishedAt: `2026-12-${day}T10:00:00Z`, dependencies: NEEDS_API })

  it('a mod for both sides says that friends need it, brings its needs and updates in place', async () => {
    mock.plugins.add({ slug: 'spark', side: 'both' }, modJar('spark'), { version: '1', dependencies: NEEDS_API, config: [{ path: 'config/spark.yaml', format: 'yaml', title: 'Настройки' }] })
    const s = await server()
    await s.install()
    expect(await s.list()).toEqual(['fapi.jar modrinth', 'spark-1.jar mcworld friends'])
    expect((await s.addons.owners(s.at)).find(({ key }) => key === 'spark-1.jar')?.files).toMatchObject([{ path: 'config/spark.yaml' }])
    newer('2', 21)
    await s.install()
    expect([await s.files(), await s.list()]).toEqual([['fapi.jar', 'spark-2.jar'], ['fapi.jar modrinth', 'spark-2.jar mcworld friends']])
    await expect(s.act('disable', 'fapi.jar')).rejects.toMatchObject({ code: 'MOD_DEPENDENCY' })
    await s.act('disable', 'spark-2.jar')
    newer('3', 22)
    await s.install()
    expect(await s.files()).toEqual(['fapi.jar', 'spark-3.jar.disabled'])
    mock.plugins.enable(ALEX, false)
    await s.act('enable', 'spark-3.jar.disabled')
    expect(await s.files()).toEqual(['fapi.jar', 'spark-3.jar'])
    await expect(s.install()).rejects.toMatchObject({ code: 'MOD_UNAVAILABLE' })
    await s.act('remove', 'spark-3.jar')
    expect(await s.files()).toEqual(['fapi.jar'])
  })

  it('a working server gets the update at its next start, and two updates in a row leave one file', async () => {
    mock.plugins.add({ slug: 'spark', side: 'server' }, modJar('spark'), { version: '1' })
    const s = await server()
    await s.install()
    s.work(true)
    newer('2', 21)
    await s.install()
    newer('3', 22)
    await s.install()
    expect([await s.files(), await s.addons.pending(s.at)]).toEqual([['spark-1.jar'], true])
    expect(await s.list()).toEqual(['fapi.jar modrinth', 'spark-3.jar mcworld'])
    await s.addons.settle(s.at)
    expect([await s.files(), await s.addons.pending(s.at)]).toEqual([['fapi.jar', 'spark-3.jar'], false])
    expect(await s.list()).toEqual(['fapi.jar modrinth', 'spark-3.jar mcworld'])
  })

  it('a plugin for Paper; a spoiled file changes nothing', async () => {
    mock.plugins.add({ slug: 'spark', side: 'server', loader: 'paper' }, pluginJar('Spark'), { version: '1' })
    const s = await server('plugin')
    await s.install()
    mock.plugins.add({ slug: 'spark' }, pluginJar('Spark', '# 2\n'), { version: '2', publishedAt: '2026-12-22T10:00:00Z' })
    mock.plugins.files.set(releaseUrl('spark', 'v2', 'spark-2.jar'), pluginJar('Other'))
    await expect(s.install()).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })
    expect([await s.files(), await s.list()]).toEqual([['spark-1.jar'], ['spark-1.jar mcworld']])
    expect((await readdir(s.at.dir)).filter((name) => name.startsWith('.mc-world'))).toEqual([])
  })

  it('never beside a copy the owner has put there', async () => {
    mock.plugins.add({ slug: 'spark', side: 'server' }, modJar('spark'), { version: '1' })
    const s = await server()
    await s.addons.add(s.at, await (async () => { const { writeFile } = await import('node:fs/promises'), path = join(root, 'mine.jar'); await writeFile(path, modJar('spark', { version: 'my' })); return path })(), () => true)
    await expect(s.install()).rejects.toMatchObject({ code: 'ADDON_DUPLICATE' })
    expect(await s.files()).toEqual(['mine.jar'])
  })
})
