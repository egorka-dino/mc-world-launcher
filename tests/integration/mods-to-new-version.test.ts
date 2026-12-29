import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHECK_EVERY, IRIS_ID, ModCatalog } from '../../src/adapters/minecraft/modCatalog'
import { nearest } from '../../src/adapters/minecraft/modMove'
import * as modSet from '../../src/adapters/minecraft/modSet'
import type { PluginSource } from '../../src/adapters/minecraft/modSet'
import { NOT_ASKED } from '../../src/core/services/PluginService'
import { LauncherError } from '../../src/shared/errors'
import type { ModChange, ModMove } from '../../src/shared/mods'
import type { Plugin } from '../../src/shared/plugins'
import { modJar } from '../helpers/jars'
import { LONG, ModrinthSite, sha512 } from '../helpers/modrinthSite'
import { sha256 } from '../helpers/pluginSite'

vi.mock('../../src/adapters/minecraft/modSet', async (load) => { const real = await load<typeof modSet>(); return { ...real, writeAtomic: vi.fn(real.writeAtomic) } })

const OLD = '26.3', NEW = '26.4'
let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'mcwl-move-')) })
afterEach(async () => {
  vi.mocked(modSet.writeAtomic).mockReset().mockImplementation((await vi.importActual<typeof modSet>('../../src/adapters/minecraft/modSet')).writeAtomic)
  await rm(root, { recursive: true, force: true })
})

const jar = (id: string, version: string, more: Record<string, unknown> = {}) => modJar(id, { version, ...more })

async function game(limits = LONG, plugins?: PluginSource) {
  const site = new ModrinthSite(OLD), dir = join(root, 'game'), time = { now: Date.UTC(2026, 11, 29) }, off = new Set<string>()
  const catalog = new ModCatalog(join(root, 'mods'), site.client(), plugins, undefined, limits, () => time.now, () => off)
  await mkdir(join(dir, 'mods'), { recursive: true })
  const folder = async (version: string) => join(root, 'mods', (await readdir(join(root, 'mods')))[0]!, version)
  const act = (id: string, action: ModChange['action'], version = OLD, kind: ModChange['kind'] = 'mod') => catalog.change(dir, { kind, version, id, action })
  /** Has a release for both versions of the game. */
  const both = async (project: string, id: string, { needs = [], ...more }: Record<string, unknown> & { needs?: string[] } = {}, install = true) => {
    const deps = needs.map((one) => ({ project: one }))
    site.publish(project, '1.0', jar(id, '1.0', more), { needs: deps })
    site.publish(project, '1.4', jar(id, '1.4', more), { games: [NEW], needs: deps })
    if (install) await act(project, 'install')
  }
  return {
    site, dir, catalog, time, off, act, both, folder,
    old: async (project: string, more = {}) => { site.publish(project, '1.0', jar(project.toLowerCase(), '1.0', more)); await act(project, 'install') },
    list: async (version = NEW) => Object.fromEntries((await catalog.list(dir, version)).items.map(({ id, version, enabled }) => [id, version + (enabled ? '' : ' off')])),
    /** Everything that is kept for a version. */
    files: async (version: string) => { const at = await folder(version); return Object.fromEntries(await Promise.all((await readdir(at).catch(() => [] as string[])).sort().map(async (name) => [name, sha512(await readFile(join(at, name)))]))) },
    works: async (version = NEW) => Boolean(await catalog.prepare(dir, version)),
    offer: () => catalog.moveOffer(dir, NEW),
    /** The next time Modrinth is asked by itself. */
    later: async () => { time.now += CHECK_EVERY + 1; return catalog.moveOffer(dir, NEW) },
    plan: (from?: string) => catalog.movePlan(dir, NEW, from),
    move: (from?: string) => catalog.move(dir, NEW, from),
  }
}
const states = (move: ModMove) => Object.fromEntries(move.items.map(({ id, state }) => [id, state]))
const outcome = (move: Promise<unknown>) => move.then(() => 'moved', (e: { code?: string }) => e.code ?? String(e))

/** As it is on Modrinth: Sodium Extra is for one Sodium exactly, Iris names one there and agrees to others. */
async function sodium(m: Awaited<ReturnType<typeof game>>) {
  const first = m.site.publish('Sodium', '0.9.3', jar('sodium', '0.9.3+mc26.3', { depends: { minecraft: '26.3.x' } }))
  m.site.publish('Extra', '0.9.6', jar('sodium-extra', '0.9.6', { depends: { sodium: '0.9.3+mc26.3' } }), { needs: [{ project: 'Sodium' }] })
  m.site.publish(IRIS_ID, '1.12.3', jar('iris', '1.12.3', { depends: { sodium: '>=0.9.3-' } }), { needs: [{ project: 'Sodium', version: first }] })
  for (const id of ['Extra', IRIS_ID]) await m.act(id, 'install')
  const next = m.site.publish('Sodium', '0.9.4', jar('sodium', '0.9.4+mc26.4', { depends: { minecraft: '26.4.x' } }), { games: [NEW] })
  m.site.publish('Extra', '0.9.9', jar('sodium-extra', '0.9.9', { depends: { sodium: '0.9.4+mc26.4' } }), { games: [NEW], needs: [{ project: 'Sodium' }] })
  m.site.publish(IRIS_ID, '1.12.5', jar('iris', '1.12.5', { depends: { sodium: '>=0.9.4-' } }), { games: [NEW], needs: [{ project: 'Sodium', version: next }] })
}

describe('mods of another version of the game', () => {
  it('are offered, shown and moved as one set, and the old one does not change', async () => {
    const m = await game()
    await sodium(m)
    await m.act(IRIS_ID, 'pin')
    const before = await m.files(OLD)
    m.site.asked.length = 0
    expect(await m.offer()).toEqual({ from: OLD, first: true, ready: ['Extra', 'Sodium', IRIS_ID] })
    // One question for the whole set.
    expect(m.site.asked).toEqual(['/version_files/update'])
    m.site.asked.length = 0
    expect(await m.offer()).toMatchObject({ ready: ['Extra', 'Sodium', IRIS_ID] })
    expect(m.site.asked).toEqual([])
    const plan = await m.plan()
    expect([plan.from, plan.sources, states(plan), await m.list()]).toEqual([OLD, [OLD], { Sodium: 'ready', Extra: 'ready', [IRIS_ID]: 'ready' }, {}])
    expect(states(await m.move())).toEqual({ Sodium: 'moved', Extra: 'moved', [IRIS_ID]: 'moved' })
    expect([await m.list(), await m.works()]).toEqual([{ Sodium: '0.9.4', Extra: '0.9.9', [IRIS_ID]: '1.12.5' }, true])
    // A kept version is a version of the file.
    expect((await m.catalog.list(m.dir, NEW)).items.every(({ pinned }) => pinned === false)).toBe(true)
    expect((await m.catalog.list(m.dir, OLD)).items.find(({ id }) => id === IRIS_ID)!.pinned).toBe(true)
    expect([await m.files(OLD), await m.works(OLD), await m.offer()]).toEqual([before, true, null])
  })

  it('come from the nearest earlier version, or from the nearest other one', async () => {
    expect(nearest(['26.4.1', '1.21.11', '26.2', '26.5', '26.3', '26.10'], '26.4')).toEqual(['26.3', '26.2', '1.21.11', '26.4.1', '26.5', '26.10'])
    const m = await game()
    for (const [version, project] of [['26.1', 'First'], ['26.2', 'Second'], [OLD, 'Third']] as const) {
      m.site.publish(project, '1.0', jar(project.toLowerCase(), '1.0'), { games: [version, NEW] })
      await m.act(project, 'install', version)
    }
    await m.act('Third', 'remove')
    expect(await m.offer()).toMatchObject({ from: '26.2', ready: ['Second'] })
    expect(await m.plan('26.1')).toMatchObject({ from: '26.1', sources: ['26.2', '26.1'], items: [{ id: 'First' }] })
    expect(await m.catalog.moveOffer(m.dir, '26.1')).toMatchObject({ from: '26.2' })
    expect(await m.catalog.moveOffer(m.dir, '1.0')).toBeNull()
  })

  it('do not replace those that are here, and then are not offered by themselves', async () => {
    const m = await game()
    await m.both('Aa', 'aa')
    await m.both('Bb', 'bb')
    m.site.publish('Aa', '1.3', jar('aa', '1.3'), { games: [NEW], id: 'Aa13', at: 99 })
    await m.act('Aa', 'install', NEW)
    m.site.publish('Aa', '2.0', jar('aa', '2.0'), { games: [NEW], at: 100 })
    expect(await m.list()).toEqual({ Aa: '1.3' })
    expect(await m.offer()).toEqual({ from: OLD, first: false, ready: [] })
    expect(states(await m.move())).toEqual({ Bb: 'moved' })
    expect(await m.list()).toEqual({ Aa: '1.3', Bb: '1.4' })
  })

  it('take only releases, bring what a new version requires, and leave what lacks a requirement', async () => {
    const m = await game()
    await m.old('Beta')
    m.site.publish('Beta', '2.0-beta', jar('beta', '2.0-beta'), { games: [NEW], type: 'beta' })
    m.site.publish('Aa', '1.0', jar('aa', '1.0'))
    m.site.publish('Aa', '1.4', jar('aa', '1.4', { depends: { lib: '*' } }), { games: [NEW], needs: [{ project: 'Lib' }] })
    m.site.publish('Lib', '1.0', jar('lib', '1.0'), { games: [NEW] })
    await m.act('Aa', 'install')
    // Its library is still for the old version, so the mod itself is no use.
    await m.old('Late')
    await m.both('User', 'user', { needs: ['Late'], depends: { late: '*' } })
    const plan = await m.plan()
    expect([states(plan), plan.needs]).toEqual([{ Beta: 'later', Aa: 'ready', Late: 'later', User: 'later' }, ['Lib']])
    const done = await m.move()
    expect([states(done), done.needs, await m.list(), await m.works()]).toEqual([{ Beta: 'later', Aa: 'moved', Late: 'later', User: 'later' }, ['Lib'], { Aa: '1.4', Lib: '1.0' }, true])
  })

  it('are looked for by the project when the old file is no longer on Modrinth', async () => {
    const m = await game()
    await m.old('Aa')
    m.site.projects.delete('Aa')
    m.site.publish('Aa', '1.4', jar('aa', '1.4'), { games: [NEW] })
    await m.old('Gone')
    m.site.projects.delete('Gone')
    expect(states(await m.move())).toEqual({ Aa: 'moved', Gone: 'later' })
  })

  it('that do not work with the rest stay behind by what their JARs say', async () => {
    const m = await game()
    await m.both('Good', 'good')
    await m.old('Liar')
    m.site.publish('Liar', '1.4', jar('liar', '1.4', { depends: { minecraft: '26.3' } }), { games: [NEW] })
    await m.old('Twin')
    m.site.publish('Twin', '1.4', jar('twin', '1.4'), { games: [NEW] })
    // The own file of the player gives the same mod and stays.
    const own = jar('twin', '7')
    await writeFile(join(m.dir, 'mods', 'twin.jar'), own)
    expect(states(await m.move())).toEqual({ Good: 'moved', Liar: 'clash', Twin: 'clash' })
    expect([await m.list(), await readdir(join(m.dir, 'mods')), await readFile(join(m.dir, 'mods', 'twin.jar'))]).toEqual([{ Good: '1.4' }, ['twin.jar'], own])
    // The same files are no news, a new one is.
    expect(await m.later()).toMatchObject({ first: false, ready: [] })
    m.site.publish('Liar', '1.5', jar('liar', '1.5'), { games: [NEW] })
    expect(await m.later()).toMatchObject({ ready: ['Liar'] })
  })

  it('stay off when they are off, whatever they get on with', async () => {
    const m = await game()
    await m.both('On', 'on')
    await m.both('Off', 'off', { needs: ['Dep'], depends: { dep: '*' } }, false)
    await m.both('Dep', 'dep')
    await m.act('Off', 'install')
    await m.act('Off', 'disable')
    m.site.publish('Off', '1.5', jar('off', '1.5', { depends: { dep: '*', more: '*' }, breaks: { on: '*' } }), { games: [NEW], needs: [{ project: 'Dep' }, { project: 'More' }] })
    m.site.publish('More', '1.0', jar('more', '1.0'), { games: [NEW] })
    const done = await m.move()
    expect([states(done), done.needs]).toEqual([{ On: 'moved', Dep: 'moved', Off: 'moved' }, []])
    expect([await m.list(), await m.works()]).toEqual([{ On: '1.4', Dep: '1.4', Off: '1.5 off' }, true])
    await m.act('On', 'disable', NEW)
    await m.act('Off', 'enable', NEW)
    expect([await m.list(), await m.works()]).toEqual([{ On: '1.4 off', Dep: '1.4', Off: '1.5', More: '1.0' }, true])
  })
})

describe('mods that have no release yet', () => {
  it('are remembered, offered when they come out, and never installed by themselves', async () => {
    const m = await game()
    await m.both('Aa', 'aa')
    await m.old('Late')
    await m.old('Later')
    await m.move()
    expect([await m.list(), await m.later()]).toEqual([{ Aa: '1.4' }, { from: OLD, first: false, ready: [] }])
    m.site.publish('Late', '1.4', jar('late', '1.4'), { games: [NEW] })
    // Even when the old version has no mods any more.
    for (const id of ['Aa', 'Late', 'Later']) await m.act(id, 'remove')
    expect(await m.later()).toEqual({ from: OLD, first: false, ready: ['Late'] })
    await m.catalog.update(m.dir, NEW, { progress: () => undefined, failed: () => undefined })
    expect(await m.list()).toEqual({ Aa: '1.4' })
    expect(states(await m.move())).toEqual({ Late: 'moved', Later: 'later' })
    expect([await m.list(), await m.later()]).toEqual([{ Aa: '1.4', Late: '1.4' }, { from: OLD, first: false, ready: [] }])
    m.site.publish('Later', '1.4', jar('later', '1.4'), { games: [NEW] })
    expect(await m.later()).toMatchObject({ ready: ['Later'] })
  })

  it('are remembered also when nothing at all can be moved', async () => {
    const m = await game()
    await m.old('Late')
    m.site.publish('Here', '1.0', jar('here', '1.0'), { games: [NEW] })
    await m.act('Here', 'install', NEW)
    expect(states(await m.plan())).toEqual({ Late: 'later' })
    expect(states(await m.move())).toEqual({ Late: 'later' })
    m.site.publish('Late', '1.4', jar('late', '1.4'), { games: [NEW] })
    expect(await m.later()).toMatchObject({ ready: ['Late'] })
  })

  it('are not offered again after a no', async () => {
    const m = await game()
    await m.both('Aa', 'aa')
    await m.old('Late')
    expect(await m.offer()).toMatchObject({ first: true, ready: ['Aa'] })
    await m.catalog.hideMove(m.dir, NEW)
    m.site.publish('Late', '1.4', jar('late', '1.4'), { games: [NEW] })
    m.site.asked.length = 0
    expect([await m.later(), m.site.asked]).toEqual([{ from: OLD, first: true, ready: [] }, []])
    // The player can still do it. Then only what is offered now is refused.
    m.site.projects.get('Late')!.shift()
    await m.old('Last')
    await m.move()
    m.site.publish('Late', '1.4', jar('late', '1.4'), { games: [NEW] })
    expect(await m.later()).toMatchObject({ ready: ['Late'] })
    await m.catalog.hideMove(m.dir, NEW)
    expect(await m.later()).toMatchObject({ ready: [] })
    m.site.publish('Last', '1.4', jar('last', '1.4'), { games: [NEW] })
    expect(await m.later()).toMatchObject({ ready: ['Last'] })
  })

  it('what the player has removed after a move does not come back with the others', async () => {
    const m = await game()
    await m.both('Aa', 'aa')
    await m.both('Bb', 'bb')
    await m.old('Late')
    await m.move()
    await m.act('Bb', 'remove', NEW)
    m.site.publish('Late', '1.4', jar('late', '1.4'), { games: [NEW] })
    expect(await m.later()).toMatchObject({ ready: ['Late'] })
    await m.move()
    expect(await m.list()).toEqual({ Aa: '1.4', Late: '1.4' })
    // From the very beginning again: nothing is offered, but all of it can be moved.
    for (const id of ['Aa', 'Late']) await m.act(id, 'remove', NEW)
    expect(await m.later()).toEqual({ from: OLD, first: false, ready: [] })
    expect(states(await m.plan())).toEqual({ Aa: 'ready', Bb: 'ready', Late: 'ready' })
  })
})

describe('a move that fails', () => {
  it.each([
    ['no network', 'DOWNLOAD_FAILED|NETWORK_OFFLINE|TypeError', LONG, (m: Awaited<ReturnType<typeof game>>) => { m.site.api = 'offline' }],
    ['no answer', 'NETWORK_OFFLINE', { ...LONG, needsMs: 300 }, (m: Awaited<ReturnType<typeof game>>) => { m.site.api = 'hangs' }],
    ['a wrong hash', 'CHECKSUM_MISMATCH', LONG, (m: Awaited<ReturnType<typeof game>>) => { m.site.cdn = 'spoiled' }],
    ['a file that does not come', 'NETWORK_OFFLINE', { ...LONG, quietMs: 300 }, (m: Awaited<ReturnType<typeof game>>) => { m.site.cdn = 'hangs' }],
    ['no space', 'ENOSPC', LONG, () => { vi.mocked(modSet.writeAtomic).mockImplementation(async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) }) }],
  ])('leaves the set as it was: %s', async (_name, code, limits, spoil) => {
    const m = await game()
    await sodium(m)
    m.site.publish('Here', '1.0', jar('here', '1.0'), { games: [NEW] })
    await m.act('Here', 'install', NEW)
    const before = [await m.files(OLD), await m.files(NEW)], { catalog, dir, site } = m
    const strict = new ModCatalog(join(root, 'mods'), site.client(), undefined, undefined, limits)
    spoil(m)
    expect(await outcome(strict.move(dir, NEW))).toMatch(new RegExp(code))
    vi.mocked(modSet.writeAtomic).mockReset().mockImplementation((await vi.importActual<typeof modSet>('../../src/adapters/minecraft/modSet')).writeAtomic)
    expect([await m.files(OLD), await m.files(NEW)]).toEqual(before)
    expect([await m.list(), await m.works()]).toEqual([{ Here: '1.0' }, true])
    Object.assign(site, { api: 'ok', cdn: 'ok' })
    await catalog.move(dir, NEW)
    expect(await m.list()).toEqual({ Here: '1.0', Sodium: '0.9.4', Extra: '0.9.9', [IRIS_ID]: '1.12.5' })
  })

  it('no network: nothing is offered now, and it is asked again soon', async () => {
    const m = await game()
    await m.both('Aa', 'aa')
    m.site.api = 'offline'
    expect(await m.offer()).toEqual({ from: OLD, first: true, ready: [] })
    m.site.api = 'ok'
    m.time.now += CHECK_EVERY / 30
    expect(await m.offer()).toMatchObject({ ready: ['Aa'] })
  })

  it('can be stopped, and one at a time', async () => {
    const m = await game()
    await sodium(m)
    const { files } = m.site
    m.site.cdn = 'hangs'
    const move = outcome(m.move())
    await vi.waitFor(() => expect(m.site.files).toBe(files + 1))
    expect(await outcome(m.move())).toBe('ALREADY_RUNNING')
    m.catalog.stopMove(m.dir)
    expect([await move, await m.list(), Object.keys(await m.files(NEW)).filter((name) => !name.endsWith('.json'))]).toEqual(['CANCELLED', {}, []])
  })

  it('a game that starts in the middle waits for the mods', async () => {
    const m = await game()
    await sodium(m)
    const move = m.move()
    await m.catalog.update(m.dir, NEW, { progress: () => undefined, failed: () => undefined })
    expect(await m.works()).toBe(true)
    await move
  })
})

describe('shaders', () => {
  it('are marked for the new version when their file fits it and Iris is there', async () => {
    const m = await game()
    await sodium(m)
    const shader = { loaders: ['iris'], ext: 'zip' }
    m.site.publish('Fits', '1', Buffer.from('fits'), { ...shader, games: [OLD, NEW] })
    m.site.publish('Old', '1', Buffer.from('old'), shader)
    for (const id of ['Fits', 'Old']) await m.act(id, 'install', OLD, 'shader')
    const iris = await readFile(join(m.dir, 'config', 'iris.properties'), 'utf8')
    expect((await m.plan()).shaders).toEqual(['Fits'])
    expect((await m.move()).shaders).toEqual(['Fits'])
    const shaders = async (version: string) => (await m.catalog.list(m.dir, version)).shaders.map(({ id }) => id)
    expect([await shaders(NEW), await shaders(OLD)]).toEqual([['Fits'], ['Fits', 'Old']])
    expect([await readFile(join(m.dir, 'config', 'iris.properties'), 'utf8'), (await readdir(join(m.dir, 'shaderpacks'))).sort()]).toEqual([iris, ['fits-1.zip', 'old-1.zip']])
  })

  it('wait for Iris', async () => {
    const m = await game()
    await sodium(m)
    m.site.projects.get(IRIS_ID)!.shift()
    m.site.publish('Fits', '1', Buffer.from('fits'), { loaders: ['iris'], ext: 'zip', games: [OLD, NEW] })
    await m.act('Fits', 'install', OLD, 'shader')
    const done = await m.move()
    expect([states(done)[IRIS_ID], done.shaders, (await m.catalog.list(m.dir, NEW)).shaders]).toEqual(['later', [], []])
  })
})

describe('mods of the MC World catalog', () => {
  const versions: Record<string, Buffer> = {}
  let answer: 'ok' | 'none' | 'signed out' | 'offline' = 'ok'
  const plugins: PluginSource = {
    find: async (slug, _kind, minecraft) => {
      if (answer === 'offline') throw new LauncherError('ACCOUNT_UNAVAILABLE')
      if (answer === 'signed out') throw new LauncherError('MOD_UNAVAILABLE', { details: NOT_ASKED })
      const file = versions[minecraft]
      if (!file || answer === 'none') throw new LauncherError('MOD_UNAVAILABLE')
      return {
        plugin: { slug, name: slug, summary: '', side: 'client', loader: 'fabric' } as Plugin,
        version: { version: minecraft, minecraft: [minecraft], publishedAt: '2026-12-20T10:00:00Z', changelog: '', config: [], dependencies: [{ source: 'modrinth', project: 'Lib', required: true }], file: { name: 'spark.jar', url: 'https://github.com/x', sha256: sha256(file), size: file.length } },
      }
    },
    download: async (file, destination) => { const bytes = Object.values(versions).find((one) => sha256(one) === file.sha256)!; await writeFile(destination, bytes); return sha512(bytes) },
  }
  const setup = async () => {
    answer = 'ok'
    Object.assign(versions, { [OLD]: jar('spark', '1', { depends: { lib: '*' } }), [NEW]: jar('spark', '2', { depends: { lib: '*' } }) })
    const m = await game(LONG, plugins)
    await m.both('Lib', 'lib', {}, false)
    await m.act('mcw:spark', 'install')
    return m
  }

  it('move together with what they require from Modrinth', async () => {
    const m = await setup()
    expect(await m.offer()).toMatchObject({ ready: ['spark', 'Lib'] })
    expect(states(await m.move())).toEqual({ 'mcw:spark': 'moved', Lib: 'moved' })
    expect([await m.list(), await m.works()]).toEqual([{ 'mcw:spark': '26.4', Lib: '1.4' }, true])
  })

  it.each([['none', 'later'], ['signed out', 'unknown'], ['offline', 'unknown']] as const)('%s: the rest moves without them', async (how, state) => {
    const m = await setup()
    answer = how
    expect(states(await m.plan())).toEqual({ 'mcw:spark': state, Lib: 'ready' })
    expect(states(await m.move())).toEqual({ 'mcw:spark': state, Lib: 'moved' })
    answer = 'ok'
    expect(await m.later()).toMatchObject({ ready: ['spark'] })
  })
})
