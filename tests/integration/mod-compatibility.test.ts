import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gamesOf, suits, tooNew, wrongGame } from '../../src/adapters/hosting/gameVersions'
import { readJar } from '../../src/adapters/hosting/jarInfo'
import { ServerAddons } from '../../src/adapters/hosting/serverAddons'
import { gameBlames } from '../../src/adapters/hosting/startFailure'
import { JoinModFiles } from '../../src/adapters/minecraft/joinMods'
import { Modrinth } from '../../src/adapters/minecraft/modrinth'
import { mustFit } from '../../src/adapters/minecraft/pluginUpdate'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import type { AddonServer } from '../../src/core/services/Addons'
import type { FriendMod } from '../../src/shared/friendMods'
import type { AddonKind } from '../../src/shared/mods'
import { modJar, pluginJar } from '../helpers/jars'

const sha = (bytes: Buffer) => createHash('sha512').update(bytes).digest('hex')
const mod = (id: string, minecraft: unknown, more: Record<string, unknown> = {}, depends: Record<string, unknown> = {}) =>
  modJar(id, { depends: { ...(minecraft === undefined ? {} : { minecraft }), ...depends }, ...more })
const info = (jar: Buffer, kind: AddonKind = 'server-mod') => readJar(jar, kind)!

describe('the versions of Minecraft in a mod', () => {
  it('are understood as Fabric Loader understands them', () => {
    for (const [range, fit, not] of [
      // Sodium, Fabric API, JEI, Lithium, Xaero's Minimap, FerriteCore, Architectury, Mod Menu.
      ['26.3.x', ['26.3', '26.3.1'], ['26.4', '26.2']],
      ['~26.3-', ['26.3', '26.3.1', '26.3-rc.1'], ['26.4', '26.2']],
      ['>=26.4-rc.2 <26.5', ['26.4', '26.4.1', '26.4-rc.2', '26.4-rc.3'], ['26.3', '26.5', '26.4-rc.1']],
      ['~26.4', ['26.4', '26.4.1'], ['26.3', '26.4-rc.1']],
      ['>=26.3 <26.4', ['26.3', '26.3.2'], ['26.4']],
      ['>=26.1 <27', ['26.1', '26.4.1'], ['1.21.1', '27.0']],
      ['>=26.3', ['26.3', '26.4'], ['26.2.1']],
      ['*', ['26.4', '1.21.1'], []],
      ['', ['26.4'], []],
      ['26.3', ['26.3', '26.3.0'], ['26.3.1', '26.4']],
      ['26.x', ['26.1', '26.4'], ['1.21.1', '27.1']],
      ['1.21.1.x', ['1.21.1'], ['1.21.2']],
      ['^1.21', ['1.21.1'], ['1.20.1', '26.4']],
      ['<=26.3', ['26.3'], ['26.4']],
      ['>26.3', ['26.4'], ['26.3']],
    ] as const) {
      for (const version of fit) expect([range, version, suits(version, [range])]).toEqual([range, version, true])
      for (const version of not) expect([range, version, suits(version, [range])]).toEqual([range, version, false])
    }
    expect([suits('26.4', ['26.3.x', '26.4.x']), suits('26.4', ['26.2', '26.3'])]).toEqual([true, false])
  })

  it('are no reason for anything when they are not clear', () => {
    for (const ranges of [undefined, [], ['${minecraft_version}'], ['>=26.x'], ['26.3.x-beta'], ['>= 26.3'], ['26.2', 'later'], ['99999999999.1']]) expect([ranges, suits('26.4', ranges)]).toEqual([ranges, null])
    expect(suits('Combat Test 8c', ['26.3'])).toBeNull()
    // What is not a text is not a range: Fabric itself will tell.
    for (const minecraft of [undefined, null, {}, [], [{}], ['26.2', null]]) expect([minecraft, wrongGame(info(mod('odd', minecraft)), '26.4')]).toEqual([minecraft, false])
  })

  it('may also be named as those it does not work with', () => {
    const jar = info(modJar('picky', { depends: { minecraft: '>=26.1' }, breaks: { minecraft: '>=26.4-', other: '*' } }))
    expect([wrongGame(jar, '26.3'), wrongGame(jar, '26.4')]).toEqual([false, true])
  })

  it('have a short name for the player', () => {
    for (const [ranges, games] of [
      [['26.3.x'], [{ from: '26.3', to: '26.3' }]], [['~26.3-'], [{ from: '26.3', to: '26.3' }]], [['>=26.4-rc.2 <26.5'], [{ from: '26.4', to: '26.4' }]], [['>=26.3 <26.4-'], [{ from: '26.3', to: '26.3' }]],
      [['26.3.1'], [{ from: '26.3.1', to: '26.3.1' }]], [['>=26.4'], [{ from: '26.4', to: null }]], [['<=26.3'], [{ from: null, to: '26.3' }]], [['<26.4'], [{ from: null, to: null, before: '26.4' }]],
      [['>=26.1 <27'], [{ from: '26.1', to: null, before: '27' }]], [['26.2', '26.2.0', '~26.3'], [{ from: '26.2', to: '26.2' }, { from: '26.3', to: '26.3' }]], [['>26.3'], []], [['*'], []], [undefined, []],
    ] as const) expect([ranges, gamesOf(ranges)]).toEqual([ranges, games])
  })

  it('a plugin is only wrong for an earlier Paper', () => {
    const api = (text: string) => info(pluginJar('P', text && `api-version: ${text}\n`), 'plugin')
    for (const [text, wrong] of [["'26.4'", true], ['26.4', true], ["'26.3.1'", true], ["'26.3'", false], ["'1.21'", false], ["'1.13'", false], ['', false], ['next', false]] as const) expect([text, tooNew(api(text), '26.3')]).toEqual([text, wrong])
  })

  it('an update by itself never brings a mod for another Minecraft', () => {
    const now = info(mod('spark', '~26.3')), later = info(mod('spark', '~26.4'))
    expect(() => mustFit([now], [later], '26.3')).toThrow()
    expect(() => mustFit([now], [info(mod('spark', '>=26.3'))], '26.3')).not.toThrow()
    // One that did not work anyway is nobody's business.
    expect(() => mustFit([now, info(mod('old', '26.2'))], [now, info(mod('old', '26.2')), info(mod('new', '*'))], '26.3')).not.toThrow()
  })
})

/** A game folder with these files in `mods/`, and mods from the catalog. */
async function game(folder: Record<string, Buffer>, catalog: Buffer[] = [], requests?: typeof fetch) {
  const root = await mkdtemp(join(tmpdir(), 'mcwl-compat-')), gameDir = join(root, 'game'), mods = join(gameDir, 'mods'), store = new MemoryStore(), shelf = join(root, 'server-mods')
  await mkdir(mods, { recursive: true })
  await mkdir(shelf)
  for (const [name, jar] of Object.entries(folder)) await writeFile(join(mods, name), jar)
  const paths = await Promise.all(catalog.map(async (jar, i) => { const path = join(root, `v${i}.jar`); await writeFile(path, jar); return path }))
  const make = () => new JoinModFiles(shelf, { enabledFiles: async () => paths }, new Modrinth(requests ?? (async () => { throw new Error('nobody is asked') })), () => gameDir, store)
  const files = make()
  /** What Fabric reads: the files of `fabric.addMods` and, without `fabric.modsFolder`, the whole `mods/`. */
  const starts = async (version: string, server?: FriendMod[], extra: FriendMod[] = []) => {
    const ready = await files.prepare(version, server && { mods: server }, extra)
    const listed = ready ? (await readFile(ready.modsFile, 'utf8')).split('\n').filter(Boolean) : paths, whole = ready?.modsFolder === undefined
    if (ready?.modsFolder) expect(await readdir(ready.modsFolder)).toEqual([])
    const all = [...listed, ...(whole ? (await readdir(mods)).map((name) => join(mods, name)) : [])]
    return (await Promise.all(all.map(async (path) => readJar(await readFile(path), 'server-mod')?.ids[0] ?? path.slice(mods.length + 1)))).sort()
  }
  const disk = async () => Object.fromEntries(await Promise.all((await readdir(mods)).sort().map(async (name) => {
    const { ino, mtimeMs, size, mode } = await stat(join(mods, name))
    return [name, { ino, mtimeMs, size, mode, hash: sha(await readFile(join(mods, name))) }] as const
  })))
  return { root, gameDir, mods, shelf, files, starts, disk, make, paths, store }
}

const API3 = mod('fabric-api', '~26.3-', { version: '0.170.0+26.3', name: 'Fabric API', provides: ['fabric'] })
const MENU = mod('modmenu', '>=26.3-', { name: 'Mod Menu' }, { fabric: '*' })

describe('a start of the game with a mod for another Minecraft in mods/', () => {
  it('leaves it out together with what needs it, and touches no file', async () => {
    const g = await game({ 'api.jar': API3, 'menu.jar': MENU, 'free.jar': mod('free', '*'), 'late.jar': mod('late', undefined, {}, { modmenu: '*' }) }), before = await g.disk()
    expect(await g.starts('26.4')).toEqual(['free'])
    expect(await g.files.skipped('26.4')).toEqual([
      { key: sha(API3), name: 'Fabric API', reason: 'version', games: [{ from: '26.3', to: '26.3' }] },
      expect.objectContaining({ name: 'Mod Menu', reason: 'needs', needs: 'Fabric API' }),
      expect.objectContaining({ name: 'Мод late', reason: 'needs', needs: 'Mod Menu' }),
    ])
    expect(await g.disk()).toEqual(before)
    // In its own version everything works again, exactly as without the launcher.
    expect(await g.files.prepare('26.3')).toBeUndefined()
    expect([await g.starts('26.3'), await g.files.skipped('26.3')]).toEqual([['fabric-api', 'free', 'late', 'modmenu'], []])
    expect(await g.disk()).toEqual(before)
  })

  it('leaves alone what it does not understand, also when something else is left out', async () => {
    const odd = { 'text.jar': Buffer.from('not a zip'), 'odd.jar': mod('odd', '${mc}'), 'silent.jar': mod('silent', undefined), 'server.jar': mod('server-only', '26.3', { environment: 'server' }) }
    const calm = await game(odd)
    expect([await calm.files.skipped('26.4'), await calm.files.prepare('26.4')]).toEqual([[], undefined])
    const g = await game({ ...odd, 'api.jar': API3 })
    expect(await g.starts('26.4')).toEqual(['odd', 'server-only', 'silent', 'text.jar'])
  })

  it('keeps the mods of the catalog, and takes one of them out by the same rule', async () => {
    const api4 = mod('fabric-api', '~26.4-', { version: '0.170.1', provides: ['fabric'] })
    const g = await game({ 'api.jar': API3, 'menu.jar': MENU }, [api4, mod('wrong', '26.3.x')])
    // The other Fabric API gives Mod Menu what it needs.
    expect(await g.starts('26.4')).toEqual(['fabric-api', 'modmenu'])
    expect((await g.files.skipped('26.4')).map(({ name }) => name)).toEqual(['Мод wrong', 'Fabric API'])
  })

  it('does not count the mod the launcher puts there itself, nor a version without Fabric', async () => {
    const g = await game({ 'mc-world-CustomSkinLoader.jar': mod('customskinloader', '26.3'), 'api.jar': API3 })
    expect((await g.files.skipped('26.4')).map(({ name }) => name)).toEqual(['Fabric API'])
    expect(await g.starts('26.4')).toEqual(['customskinloader'])
    expect([await g.files.skipped('1.5.2'), await g.files.prepare('1.5.2')]).toEqual([[], undefined])
  })

  it('works the same on a server, whose own mods take the free place', async () => {
    const g = await game({ 'api.jar': API3, 'menu.jar': MENU, 'free.jar': mod('free', '*') }), api4 = mod('fabric-api', '~26.4-', { version: '0.170.1', provides: ['fabric'] }), before = await g.disk()
    // A MC World server, and somebody else's: nothing is known about their mods.
    expect(await g.starts('26.4', [])).toEqual(['free'])
    const wanted: FriendMod = { id: 'fabric-api', name: 'Fabric API', version: '0.170.1', sha512: sha(api4) }
    await writeFile(join(g.shelf, `${sha(api4)}.jar`), api4)
    // Mod Menu gets its Fabric API from the server here.
    expect(await g.starts('26.4', [wanted])).toEqual(['fabric-api', 'free', 'modmenu'])
    expect(await g.starts('26.4', [], [wanted])).toEqual(['fabric-api', 'free', 'modmenu'])
    expect(await g.disk()).toEqual(before)
  })

  it('says a server has replaced only what would work without it', async () => {
    const g = await game({ 'api.jar': API3, 'map.jar': mod('map', '26.4.x', { version: '1' }) }, [], async () => Response.json({}))
    const server = (id: string): FriendMod => ({ id, name: id, version: '9', sha512: 'a'.repeat(128) })
    const { add, replaced } = await g.files.compare('26.4', [server('fabric-api'), server('map')])
    expect([add.map(({ id }) => id), replaced]).toEqual([['fabric-api', 'map'], ['Мод map']])
  })
})

const FAILED = (id: string) => [`[ERROR] FabricLoader: Minecraft has crashed!`, `net.fabricmc.loader.impl.FormattedException: java.lang.RuntimeException: Could not execute entrypoint stage 'client' due to errors, provided by '${id}' at 'a.B'!`]

describe('the mod that did not let the game start', () => {
  it('is named only when the log leaves no doubt', () => {
    expect(gameBlames(FAILED('castle'))).toEqual(['castle'])
    expect(gameBlames([...FAILED('castle'), ...FAILED('castle')])).toEqual(['castle'])
    expect(gameBlames([...FAILED('castle'), ...FAILED('other')])).toEqual(['castle', 'other'])
    expect(gameBlames(["\t - Mod 'Castle' (castle) 1.0 requires version 2 or later of mod 'Base' (base), which is missing!"])).toEqual(['castle'])
    // Which of the two has to go is not known.
    expect(gameBlames(["\t - Mod 'Sodium' (sodium) 0.9.4 is incompatible with any version of mod 'OptiFabric' (optifabric), but a matching version is present: 1.0!"])).toEqual(['sodium', 'optifabric'])
    expect(gameBlames(['[ERROR] mixin: Mixin apply for mod castle failed castle.mixins.json:A from mod castle -> b.C'])).toEqual(['castle'])
    expect(gameBlames(['[WARN] mixin: Mixin apply for mod castle failed castle.mixins.json:A', '[INFO] x: Loading 5 mods:', '\t- castle 1.0', 'java.lang.OutOfMemoryError', '\tat castle.Main.run(Main.java:1)'])).toEqual([])
  })

  it('in mods/ is turned off without a change of the file, for this version alone, and can be turned on again', async () => {
    const castle = mod('castle', '*', { name: 'Castle Blocks' }), g = await game({ 'castle.jar': castle, 'on-top.jar': mod('on-top', '*', {}, { castle: '*' }), 'free.jar': mod('free', '*') }), before = await g.disk()
    const never = async () => { throw new Error('not from the catalog') }
    await g.starts('26.4')
    expect(g.files.culprit(FAILED('castle'))).toBe('Castle Blocks')
    await g.files.turnOffCulprit(FAILED('castle'), never)
    expect(await g.starts('26.4')).toEqual(['free'])
    expect(await g.files.skipped('26.4')).toMatchObject([{ name: 'Castle Blocks', reason: 'off' }, { name: 'Мод on-top', reason: 'needs', needs: 'Castle Blocks' }])
    expect(await g.disk()).toEqual(before)
    expect(await g.starts('26.3')).toEqual(['castle', 'free', 'on-top'])
    // The next run of the launcher knows it too. Another file under the same name is another mod.
    expect(await g.make().skipped('26.4')).toHaveLength(2)
    g.files.turnOn('26.4', sha(castle))
    expect([await g.files.skipped('26.4'), await g.starts('26.4')]).toEqual([[], ['castle', 'free', 'on-top']])
    expect(await g.disk()).toEqual(before)
  })

  it('from the catalog is turned off there', async () => {
    const g = await game({}, [mod('castle', '*')]), asked: string[] = []
    await g.starts('26.4')
    await g.files.turnOffCulprit(FAILED('castle'), async (dir, version, path) => asked.push(dir, version, path))
    expect([asked, g.store.get('modsOff')]).toEqual([[g.gameDir, '26.4', g.paths[0]], undefined])
  })

  it('is not guessed', async () => {
    const twin = (name: string) => mod(name, '*', { provides: ['shared'] })
    const g = await game({ 'a.jar': twin('a'), 'b.jar': twin('b'), 'mc-world-skin.jar': mod('customskinloader', '*'), 'old.jar': mod('old', '26.3') })
    expect(g.files.culprit(FAILED('a'))).toBeNull()
    await g.starts('26.4')
    // Two owners of the name, two names, one nobody has, the launcher's own, and one that was not in the game.
    for (const log of [FAILED('shared'), [...FAILED('a'), ...FAILED('b')], [...FAILED('a'), ...FAILED('gone')], FAILED('minecraft'), FAILED('customskinloader'), FAILED('old'), []]) expect([log, g.files.culprit(log)]).toEqual([log, null])
    await expect(g.files.turnOffCulprit(FAILED('gone'), async () => undefined)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})

/** Modrinth knows `known`; the project has a build for 26.4 only when `better` is there. */
async function server(kind: AddonKind, version: string, known: Buffer[] = [], better?: Buffer, down = false) {
  const dir = await mkdtemp(join(tmpdir(), 'mcwl-wrong-')), at: AddonServer = { dir, version, kind, mobs: false }, loaders = [kind === 'plugin' ? 'paper' : 'fabric']
  const build = (id: string, jar: Buffer, game: string) => ({
    id, project_id: 'Proj', version_number: `for-${game}`, version_type: 'release', date_published: '2026-12-01T10:00:00Z', game_versions: [game], loaders, dependencies: [],
    files: [{ url: `https://cdn.modrinth.com/${id}.jar`, filename: `${id}.jar`, size: jar.length, primary: true, hashes: { sha512: sha(jar) } }],
  })
  const addons = new ServerAddons(new Modrinth(async (input, init) => {
    const url = new URL(String(input))
    if (down) throw new TypeError('offline')
    if (url.hostname === 'cdn.modrinth.com') return new Response(better)
    if (url.pathname.endsWith('/version_files')) return Response.json(Object.fromEntries(known.filter((jar) => String(init?.body).includes(sha(jar))).map((jar) => [sha(jar), build('old', jar, '1.0')])))
    if (url.pathname.endsWith('/version')) return Response.json(better ? [build('new', better, version)] : [])
    return Response.json({ title: 'Проект', description: '', downloads: 1, icon_url: null, client_side: 'optional', server_side: 'required' })
  }), 50)
  const file = async (jar: Buffer) => { const path = join(await mkdtemp(join(tmpdir(), 'mcwl-jar-')), 'chosen.jar'); await writeFile(path, jar); return path }
  return { addons, at, file, add: async (jar: Buffer, agreed?: string) => addons.add(at, await file(jar), () => true, agreed), files: () => readdir(join(dir, kind === 'plugin' ? 'plugins' : 'mods')).catch(() => []) }
}

describe('a JAR for another Minecraft on an own server', () => {
  it('is asked about, and nothing is put there until the owner decides', async () => {
    const old = mod('lithium', '~26.3', { name: 'Lithium' }), fresh = mod('lithium', '~26.4', { name: 'Lithium' }), s = await server('server-mod', '26.4', [old], fresh)
    expect(await s.add(old)).toEqual({ title: 'Lithium', kind: 'server-mod', version: '26.4', games: [{ from: '26.3', to: '26.3' }], hash: sha(old), better: { project: 'Proj', version: 'for-26.4' } })
    expect([await s.files(), await s.addons.list(s.at)]).toEqual([[], []])
    await s.addons.change(s.at, { action: 'install', project: 'Proj' }, () => true)
    expect(await s.files()).toEqual(['new.jar'])
  })

  it('goes there when the owner wants it all the same, and only that very file', async () => {
    const old = mod('lithium', '~26.3'), s = await server('server-mod', '26.4')
    expect(await s.add(old, sha(Buffer.from('another')))).toMatchObject({ hash: sha(old) })
    expect(await s.add(old, sha(old))).toBeNull()
    expect(await s.files()).toEqual(['chosen.jar'])
    await expect(s.add(old)).rejects.toMatchObject({ code: 'ADDON_DUPLICATE' })
  })

  it('has no other build to offer when Modrinth does not know the file, has none for this server, or is silent', async () => {
    const old = mod('lithium', '~26.3')
    for (const s of [await server('server-mod', '26.4', [], mod('lithium', '*')), await server('server-mod', '26.4', [old]), await server('server-mod', '26.4', [old], old, true)]) expect(await s.add(old)).toMatchObject({ better: null })
  })

  it('is no question when it fits or it is not clear', async () => {
    for (const range of ['*', '26.4.x', ['26.3', '>=26.4-'], '${mc}', undefined]) expect(await (await server('server-mod', '26.4')).add(mod('some', range))).toBeNull()
  })

  it('for Paper is only one that needs a later version', async () => {
    const plugin = (api: string) => pluginJar('Chunky', `api-version: '${api}'\n`), s = await server('plugin', '26.3', [plugin('26.4')], plugin('26.3'))
    expect(await s.add(plugin('26.4'))).toMatchObject({ title: 'Chunky', kind: 'plugin', games: [{ from: '26.4', to: null }], better: { project: 'Proj' } })
    expect(await s.add(plugin('1.13'))).toBeNull()
  })
})
