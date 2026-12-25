import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { ownServerFiles as files } from '../../src/adapters/hosting/ownServerFiles'
import { isSafePath, readStoredZip } from '../../src/adapters/hosting/storedZip'
import { storedZip } from '../helpers/storedZip'

const mob = (over: Record<string, string> = {}) => storedZip({
  'mc-world.json': JSON.stringify({ madeBy: 'mc-world', id: 'dragon', name: 'Дракон' }), 'mobs/dragon.yml': 'Type: ZOMBIE\nSkills:\n  - damage{amount=2} @target ~onAttack\n',
  'skills/dragon_1.yml': 'dragon_1:\n  Skills:\n    - sound{s=mob_dragon:s1}\n', 'pack.mcmeta': '{}', 'assets/mob_dragon/sounds.json': '{}', 'assets/mob_dragon/sounds/s1.ogg': 'OggS', 'model.bbmodel': '{"v":1}', ...over,
})
const folder = () => mkdtemp(join(tmpdir(), 'mcwl-own-'))

describe('the ZIP of the site', () => {
  it('reads stored entries', () => {
    expect(readStoredZip(storedZip({ 'pack.mcmeta': '{}', 'data/a/function/b.mcfunction': 'say hi' })).map((e) => [e.path, e.content.toString()])).toEqual([['pack.mcmeta', '{}'], ['data/a/function/b.mcfunction', 'say hi']])
  })

  it.each(['../a.json', 'a/../../b', '/etc/passwd', 'a//b', 'C:/x', 'a\\b', './a', 'data/..', 'a/con.yml', 'nul', 'a/b.', 'A.yml', 'a b', 'папка/x', '', 'a/'])('refuses the path %j', (path) => {
    expect(isSafePath(path)).toBe(false)
    expect(() => readStoredZip(storedZip({ [path]: 'x' }))).toThrow()
  })

  it('refuses compressed, doubled, hidden, cut and changed content', () => {
    const good = storedZip({ 'a.json': '{}', 'b.json': '{}' })
    expect(() => readStoredZip(storedZip({ 'a.json': '{}' }).fill('a', 36, 37))).toThrow()
    const doubled = Buffer.from(good.toString('latin1').replaceAll('b.json', 'a.json'), 'latin1')
    expect(() => readStoredZip(doubled)).toThrow(/checksum/)
    expect(() => readStoredZip(Buffer.concat([Buffer.from('x'), good]))).toThrow()
    expect(() => readStoredZip(Buffer.concat([good, Buffer.from('x')]))).toThrow()
    expect(() => readStoredZip(good.subarray(0, -5))).toThrow()
    expect(() => readStoredZip(storedZip({ a: '1', 'a/b': '2' }))).toThrow()
    const packed = deflateRawSync(Buffer.alloc(1000)), bomb = storedZip({ 'a.json': packed })
    bomb.writeUInt16LE(8, 8); bomb.writeUInt16LE(8, bomb.length - 22 - 52 + 10)
    expect(() => readStoredZip(bomb)).toThrow()
  })
})

describe('mobs on an own server', () => {
  it('puts, replaces, lists and removes a mob inside the two plugin folders only', async () => {
    const dir = await folder()
    await files.putMob(dir, 'dragon', mob())
    expect(await files.mobs(dir)).toEqual([{ id: 'dragon', name: 'Дракон' }])
    expect(await readFile(join(dir, 'plugins/BetterModel/models/dragon.bbmodel'), 'utf8')).toBe('{"v":1}')
    expect(await readdir(join(dir, 'plugins/BetterMob'))).toEqual(['packs'])
    const next = Object.fromEntries(readStoredZip(mob({ 'model.bbmodel': '{"v":2}' })).filter((e) => !e.path.startsWith('skills')).map((e) => [e.path, e.content]))
    await files.putMob(dir, 'dragon', storedZip(next))
    expect(await readFile(join(dir, 'plugins/BetterModel/models/dragon.bbmodel'), 'utf8')).toBe('{"v":2}')
    expect(await readdir(join(dir, 'plugins/BetterMob/packs/dragon'))).not.toContain('skills')
    expect(await files.removeMob(dir, 'dragon')).toBe(true)
    expect(await files.removeMob(dir, 'dragon')).toBe(false)
    expect(await readdir(join(dir, 'plugins/BetterModel/models'))).toEqual([])
  })

  it.each([
    ['a jar', { 'plugins/evil.jar': 'x' }], ['a file of another mob', { 'mobs/other/x.yml': 'a: 1' }], ['sounds of another mob', { 'assets/mob_cow/sounds.json': '{}' }],
    ['a script', { 'mobs/run.sh': 'x' }], ['a skill with a console command', { 'skills/dragon_1.yml': 'a:\n  Skills:\n    - command{c="op Steve";asConsole=true}\n' }],
    ['a command hidden by an escape', { 'skills/dragon_1.yml': 'a:\n  Skills:\n    - "\\x63ommand{c=stop}"\n' }], ['broken YAML', { 'mobs/dragon.yml': 'a: [' }],
  ])('refuses %s and leaves nothing behind', async (_name, extra) => {
    const dir = await folder()
    await expect(files.putMob(dir, 'dragon', mob(extra as unknown as Record<string, string>))).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })
    expect(await readdir(dir)).toEqual([])
  })

  it('does not touch a mob somebody put there by hand, nor follow a link out of the server', async () => {
    const dir = await folder(), outside = await folder()
    await mkdir(join(dir, 'plugins/BetterMob/packs/dragon'), { recursive: true })
    await writeFile(join(dir, 'plugins/BetterMob/packs/dragon/own.yml'), 'mine')
    await expect(files.putMob(dir, 'dragon', mob())).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(await files.removeMob(dir, 'dragon')).toBe(false)
    const linked = await folder()
    await symlink(outside, join(linked, 'plugins'))
    await expect(files.putMob(linked, 'dragon', mob())).rejects.toBeTruthy()
    expect(await readdir(outside)).toEqual([])
  })
})

describe('data packs on an own server', () => {
  it('writes only into the world\'s datapacks', async () => {
    const dir = await folder(), zip = storedZip({ 'pack.mcmeta': '{}', 'data/ns/function/start.mcfunction': 'say hi' })
    await files.putDatapack(dir, 'world', 'mcworld_items', zip)
    expect(await readFile(join(dir, 'world/datapacks/mcworld_items.zip'))).toEqual(zip)
    expect(await files.datapackHash(dir, 'world', 'mcworld_items')).toMatch(/^[a-f0-9]{64}$/)
    expect(await files.removeDatapack(dir, 'world', 'mcworld_items')).toBe(true)
    expect(await files.datapackHash(dir, 'world', 'mcworld_items')).toBeNull()
    await expect(files.putDatapack(dir, 'world', 'x', storedZip({ 'pack.mcmeta': '{}', 'data/ns/evil.jar': 'x' }))).rejects.toBeTruthy()
    await expect(files.putDatapack(dir, 'world', 'x', storedZip({ 'data/ns/a.json': '{}' }))).rejects.toBeTruthy()
  })
})
