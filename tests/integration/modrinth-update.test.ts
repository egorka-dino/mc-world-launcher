import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHECK_EVERY, KEEP_PREVIOUS, ModCatalog } from '../../src/adapters/minecraft/modCatalog'
import * as modSet from '../../src/adapters/minecraft/modSet'
import { modJar } from '../helpers/jars'
import { LONG, ModrinthSite } from '../helpers/modrinthSite'

vi.mock('../../src/adapters/minecraft/modSet', async (load) => { const real = await load<typeof modSet>(); return { ...real, writeAtomic: vi.fn(real.writeAtomic) } })

const GAME = '26.3'
let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'mcwl-modrinth-')) })
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })

const jar = (id: string, version: string, more: Record<string, unknown> = {}) => modJar(id, { version, ...more })

async function game() {
  const site = new ModrinthSite(GAME), dir = join(root, 'game'), time = { now: Date.UTC(2026, 11, 29) }, off = new Set<string>()
  const withLimits = (limits: typeof LONG) => new ModCatalog(join(root, 'mods'), site.client(), undefined, undefined, limits, () => time.now, () => off), catalog = withLimits(LONG)
  await mkdir(join(dir, 'mods'), { recursive: true })
  const names = async () => (await readdir(join(root, 'mods'), { recursive: true })).filter((name) => /\.(?:jar|tmp)$/.test(name)).map((name) => name.split(/[\\/]/).at(-1)!).sort()
  return {
    site, dir, catalog, time, off, names,
    act: (id: string, action: 'install' | 'enable' | 'disable' | 'remove' | 'pin' | 'unpin') => catalog.change(dir, { kind: 'mod', version: GAME, id, action }),
    /** The next start for which the time to ask has come. */
    update: async (limits = LONG) => {
      const failed: string[] = [], progress: number[] = []
      time.now += CHECK_EVERY + 1
      await withLimits(limits).update(dir, GAME, { progress: (f) => void progress.push(f), failed: (id, e) => void failed.push(`${id} ${(e as { code?: string }).code ?? String(e)}`) })
      return { failed, progress }
    },
    list: async () => Object.fromEntries((await catalog.list(dir, GAME)).items.map(({ id, version, enabled }) => [id, version + (enabled ? '' : ' off')])),
    works: async () => Boolean(await catalog.prepare(dir, GAME)),
    own: (name: string, bytes: Buffer) => writeFile(join(dir, 'mods', name), bytes),
  }
}
type Game = Awaited<ReturnType<typeof game>>

/** As it is on Modrinth: Sodium Extra is for one version of Sodium exactly; Iris names one there but agrees to later ones in its JAR. */
async function sodium(m: Game) {
  const first = m.site.publish('Sodium', '0.9.3', jar('sodium', '0.9.3+mc26.3'))
  m.site.publish('Extra', '0.9.6', jar('sodium-extra', '0.9.6', { depends: { sodium: '0.9.3+mc26.3' } }), { needs: [{ project: 'Sodium' }] })
  m.site.publish('Iris', '1.12.3', jar('iris', '1.12.3', { depends: { sodium: '>=0.9.3-' } }), { needs: [{ project: 'Sodium', version: first }] })
  for (const id of ['Extra', 'Iris']) await m.act(id, 'install')
}
const newSodium = (m: Game) => m.site.publish('Sodium', '0.9.4', jar('sodium', '0.9.4+mc26.3'))
const newExtra = (m: Game) => m.site.publish('Extra', '0.9.7', jar('sodium-extra', '0.9.7', { depends: { sodium: '0.9.4+mc26.3' } }), { needs: [{ project: 'Sodium' }] })

describe('mods from Modrinth before a start of the game', () => {
  it('Sodium, Sodium Extra and Iris change together, and Iris can still be turned off and on', async () => {
    const m = await game()
    await sodium(m)
    newSodium(m)
    newExtra(m)
    m.site.asked.length = 0
    const { failed, progress } = await m.update()
    expect([failed, progress.at(-1)]).toEqual([[], 1])
    expect(await m.list()).toEqual({ Sodium: '0.9.4', Extra: '0.9.7', Iris: '1.12.3' })
    // One question for all of them, and one for their dates.
    expect(m.site.asked.sort()).toEqual(['/version_files', '/version_files/update'])
    await m.act('Iris', 'disable')
    await m.act('Iris', 'enable')
    expect([await m.list(), await m.works()]).toEqual([{ Sodium: '0.9.4', Extra: '0.9.7', Iris: '1.12.3' }, true])
    // Sodium is still what Iris needs.
    await expect(m.act('Sodium', 'disable')).rejects.toMatchObject({ code: 'MOD_DEPENDENCY' })
  })

  it('what works only with the earlier version keeps it, and the rest changes', async () => {
    const m = await game()
    await sodium(m)
    m.site.publish('Lithium', '1.0', jar('lithium', '1.0'))
    await m.act('Lithium', 'install')
    m.site.publish('Lithium', '1.1', jar('lithium', '1.1'))
    newSodium(m)
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.3', Extra: '0.9.6', Iris: '1.12.3', Lithium: '1.1' })
    newExtra(m)
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.4', Extra: '0.9.7', Iris: '1.12.3', Lithium: '1.1' })
  })

  it('goes on without the one that nothing can be found for', async () => {
    const m = await game()
    for (const id of ['Aa', 'Bb', 'Cc', 'Dd', 'Ee']) { m.site.publish(id, '1.0', jar(id.toLowerCase(), '1.0')); await m.act(id, 'install') }
    m.site.publish('Aa', '2.0', jar('aa', '2.0'), { needs: [{ project: 'Nothing' }] })
    m.site.publish('Bb', '2.0', jar('bb', '2.0', { breaks: { cc: '>=2.0' } }))
    m.site.publish('Cc', '2.0', jar('cc', '2.0', { breaks: { bb: '>=2.0' } }))
    m.site.publish('Dd', '2.0', jar('dd', '2.0', { depends: { minecraft: '26.4' } }))
    m.site.publish('Ee', '2.0', jar('ee', '2.0', { depends: { fabricloader: '>=99' } }))
    const { failed } = await m.update(), list = await m.list()
    expect(failed).toEqual(['Aa DOWNLOAD_FAILED'])
    expect(list).toMatchObject({ Aa: '1.0', Dd: '1.0', Ee: '1.0' })
    // One of the two that do not get on.
    expect([list['Bb'], list['Cc']].sort()).toEqual(['1.0', '2.0'])
  })

  it('brings what a new version has begun to need, unless the player has it', async () => {
    const m = await game()
    m.site.publish('Aa', '1.0', jar('aa', '1.0'))
    await m.act('Aa', 'install')
    m.site.publish('Lib', '1.0', jar('lib', '1.0'))
    m.site.publish('Lib', '1.1-beta', jar('lib', '1.1-beta'), { type: 'beta' })
    m.site.publish('Aa', '2.0', jar('aa', '2.0', { depends: { lib: '*' } }), { needs: [{ project: 'Lib' }] })
    await m.own('lib.jar', jar('lib', '7'))
    await m.update()
    expect(await m.list()).toEqual({ Aa: '2.0' })
    m.site.publish('Aa', '3.0', jar('aa', '3.0', { depends: { lib: '*', more: '*' } }), { needs: [{ project: 'More' }] })
    m.site.publish('More', '1.0', jar('more', '1.0'))
    await m.update()
    expect([await m.list(), await m.works()]).toEqual([{ Aa: '3.0', More: '1.0' }, true])
  })

  it('takes only releases, and never an earlier version', async () => {
    const m = await game()
    m.site.publish('Aa', '2.0-beta.1', jar('aa', '2.0-beta.1'), { type: 'beta' })
    await m.act('Aa', 'install')
    const start = await m.list()
    expect(start).toEqual({ Aa: '2.0-beta.1' })
    await m.update()
    expect(await m.list()).toEqual(start)
    // A fix of an old branch is published later, but it is still earlier.
    m.site.publish('Aa', '1.1', jar('aa', '1.1'))
    await m.update()
    expect(await m.list()).toEqual(start)
    m.site.publish('Aa', '2.0', jar('aa', '2.0'))
    m.site.publish('Aa', '3.0-alpha', jar('aa', '3.0-alpha'), { type: 'alpha' })
    await m.update()
    expect(await m.list()).toEqual({ Aa: '2.0' })
  })

  it('asks once in a while, and sooner after a failure', async () => {
    const m = await game(), start = () => m.catalog.update(m.dir, GAME, { progress: () => undefined, failed: () => undefined })
    m.site.publish('Aa', '1.0', jar('aa', '1.0'))
    await m.act('Aa', 'install')
    await m.update()
    m.site.asked.length = 0
    await start()
    m.time.now += CHECK_EVERY / 2
    await start()
    expect(m.site.asked).toEqual([])
    m.site.api = 'offline'
    await m.update()
    m.site.api = 'ok'
    m.site.publish('Aa', '2.0', jar('aa', '2.0'))
    m.time.now += CHECK_EVERY / 30
    await start()
    expect(await m.list()).toEqual({ Aa: '2.0' })
  })

  it.each([
    ['no network', LONG, (m: Game) => { m.site.api = 'offline' }],
    ['no answer', { ...LONG, catalogMs: 200 }, (m: Game) => { m.site.api = 'hangs' }],
    ['a wrong hash', LONG, (m: Game) => { m.site.cdn = 'spoiled' }],
    ['a file that does not come', { ...LONG, quietMs: 200 }, (m: Game) => { m.site.cdn = 'hangs' }],
    ['no space for the list', LONG, () => { vi.mocked(modSet.writeAtomic).mockImplementation(async (file) => { if (file.endsWith('installed.json')) throw Object.assign(new Error('full'), { code: 'ENOSPC' }) }) }],
  ])('the earlier set stays whole: %s', async (_name, limits, spoil) => {
    const m = await game()
    await sodium(m)
    const [before, names] = [await m.list(), await m.names()]
    newSodium(m)
    newExtra(m)
    spoil(m)
    const from = Date.now(), { failed } = await m.update(limits)
    vi.mocked(modSet.writeAtomic).mockReset().mockImplementation((await vi.importActual<typeof modSet>('../../src/adapters/minecraft/modSet')).writeAtomic)
    expect(failed).toHaveLength(1)
    expect(Date.now() - from).toBeLessThan(10_000)
    expect([await m.list(), await m.works(), await m.catalog.restorable(m.dir, GAME)]).toEqual([before, true, false])
    expect((await m.names()).filter((name) => !name.endsWith('.jar'))).toEqual([])
    expect(await m.names()).toEqual(expect.arrayContaining(names))
    // The next time it works, and nothing extra is left.
    Object.assign(m.site, { api: 'ok', cdn: 'ok' })
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.4', Extra: '0.9.7', Iris: '1.12.3' })
  })

  it('a launcher that was closed in the middle leaves one of the two sets', async () => {
    const m = await game()
    await sodium(m)
    newSodium(m)
    newExtra(m)
    const dir = join(root, 'mods', (await readdir(join(root, 'mods')))[0]!, GAME)
    // The new files are in their places, the list has not changed.
    await writeFile(join(dir, 'Sodium094.jar'), 'half')
    await writeFile(join(dir, 'Extra097.jar.1.tmp'), 'half')
    expect([await m.list(), await m.works()]).toEqual([{ Sodium: '0.9.3', Extra: '0.9.6', Iris: '1.12.3' }, true])
    await m.update()
    expect([await m.list(), await m.works()]).toEqual([{ Sodium: '0.9.4', Extra: '0.9.7', Iris: '1.12.3' }, true])
    expect(await m.names()).toEqual(['Extra096.jar', 'Extra097.jar', 'Iris1123.jar', 'Sodium093.jar', 'Sodium094.jar'])
  })

  it('what is turned off stays off and can be turned on again', async () => {
    const m = await game()
    await sodium(m)
    await m.act('Extra', 'disable')
    newSodium(m)
    await m.update()
    // The one that is off holds nobody back.
    expect(await m.list()).toEqual({ Sodium: '0.9.4', Extra: '0.9.6 off', Iris: '1.12.3' })
    await expect(m.act('Extra', 'enable')).rejects.toMatchObject({ code: 'MOD_DEPENDENCY', params: { name: 'Мод sodium' } })
    newExtra(m)
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.4', Extra: '0.9.7 off', Iris: '1.12.3' })
    await m.act('Extra', 'enable')
    expect(await m.works()).toBe(true)
  })

  it('the files of the player do not change, and their needs count', async () => {
    const m = await game()
    await sodium(m)
    await m.act('Extra', 'remove')
    const mine = jar('mine', '1', { depends: { sodium: '<0.9.4' } })
    await m.own('mine.jar', mine)
    newSodium(m)
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.3', Iris: '1.12.3' })
    // Turned off, it is in nobody's way.
    const { sha512 } = await import('../helpers/modrinthSite')
    m.off.add(sha512(mine))
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.4', Iris: '1.12.3' })
    expect([await readdir(join(m.dir, 'mods')), await readFile(join(m.dir, 'mods', 'mine.jar'))]).toEqual([['mine.jar'], mine])
  })
})

describe('a version the player keeps', () => {
  it('does not change, and the others are chosen around it', async () => {
    const m = await game()
    await sodium(m)
    await m.act('Extra', 'pin')
    expect((await m.catalog.list(m.dir, GAME)).items.map(({ id, pinned }) => [id, pinned])).toEqual(expect.arrayContaining([['Extra', true], ['Sodium', false]]))
    newSodium(m)
    newExtra(m)
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.3', Extra: '0.9.6', Iris: '1.12.3' })
    // Free again: the very next start takes it.
    await m.act('Extra', 'unpin')
    await m.catalog.update(m.dir, GAME, { progress: () => undefined, failed: () => undefined })
    expect(await m.list()).toEqual({ Sodium: '0.9.4', Extra: '0.9.7', Iris: '1.12.3' })
  })
})

describe('back to the versions before the update', () => {
  it('brings all of them back, does not take the same ones again, and takes later ones', async () => {
    const m = await game()
    await sodium(m)
    newSodium(m)
    newExtra(m)
    m.site.publish('Iris', '1.12.4', jar('iris', '1.12.4', { depends: { sodium: '>=0.9.3-', lib: '*' } }), { needs: [{ project: 'Lib' }] })
    m.site.publish('Lib', '1.0', jar('lib', '1.0'))
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.4', Extra: '0.9.7', Iris: '1.12.4', Lib: '1.0' })
    expect(await m.catalog.restorable(m.dir, GAME)).toBe(true)
    // What the player has done since then stays.
    await m.act('Extra', 'disable')
    await m.catalog.restore(m.dir, GAME)
    expect([await m.list(), await m.works()]).toEqual([{ Sodium: '0.9.3', Extra: '0.9.6 off', Iris: '1.12.3' }, true])
    expect(await m.names()).toEqual(['Extra096.jar', 'Iris1123.jar', 'Sodium093.jar'])
    expect(await m.catalog.restorable(m.dir, GAME)).toBe(false)
    await expect(m.catalog.restore(m.dir, GAME)).rejects.toMatchObject({ code: 'MOD_UNAVAILABLE' })
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.3', Extra: '0.9.6 off', Iris: '1.12.3' })
    m.site.publish('Sodium', '0.9.5', jar('sodium', '0.9.5+mc26.3'))
    m.site.publish('Extra', '0.9.8', jar('sodium-extra', '0.9.8', { depends: { sodium: '0.9.5+mc26.3' } }), { needs: [{ project: 'Sodium' }] })
    await m.update()
    expect(await m.list()).toEqual({ Sodium: '0.9.5', Extra: '0.9.8 off', Iris: '1.12.3' })
  })

  it('is offered until a game has started, and the files are kept for a while', async () => {
    const m = await game()
    await sodium(m)
    newSodium(m)
    newExtra(m)
    await m.update()
    await m.catalog.approve(m.dir, GAME)
    expect([await m.catalog.restorable(m.dir, GAME), (await m.names()).length]).toEqual([false, 5])
    m.time.now += KEEP_PREVIOUS
    await m.update()
    expect(await m.names()).toEqual(['Extra097.jar', 'Iris1123.jar', 'Sodium094.jar'])
    // Only the latest update has its earlier files.
    for (const version of ['0.9.5', '0.9.6']) {
      m.site.publish('Sodium', version, jar('sodium', version))
      m.site.publish('Extra', `1.${version}`, jar('sodium-extra', `1.${version}`, { depends: { sodium: version } }), { needs: [{ project: 'Sodium' }] })
      await m.update()
    }
    expect(await m.names()).toEqual(['Extra1095.jar', 'Extra1096.jar', 'Iris1123.jar', 'Sodium095.jar', 'Sodium096.jar'])
  })
})
