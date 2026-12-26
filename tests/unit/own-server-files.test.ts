import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { ownServerFiles as files } from '../../src/adapters/hosting/ownServerFiles'
import { CONDITIONS, MECHANICS, TARGETERS, checkMobFiles } from '../../src/adapters/hosting/mobFiles'
import { isSafePath, readStoredZip } from '../../src/adapters/hosting/storedZip'
import { storedZip } from '../helpers/storedZip'

const mob = (over: Record<string, string> = {}) => storedZip({
  'mc-world.json': JSON.stringify({ madeBy: 'mc-world', id: 'dragon', name: 'Дракон' }), 'mobs/dragon.yml': 'Type: ZOMBIE\nSkills:\n  - damage{amount=2} @trigger ~onAttack\n',
  'skills/dragon.yml': 'dragon_1:\n  Skills:\n    - sound{s=mob_dragon:s1}\n', 'pack.mcmeta': '{}', 'assets/mob_dragon/sounds.json': '{}', 'assets/mob_dragon/sounds/s1.ogg': 'OggS', 'model.bbmodel': '{"v":1}', ...over,
})
const skill = (line: string) => ({ 'skills/dragon.yml': `a:\n  Skills:\n    - ${line}\n` })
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
    ['a script', { 'mobs/run.sh': 'x' }], ['a skill with a console command', skill('command{c="op Steve";asConsole=true}')], ['a command hidden by an escape', skill('"\\x63ommand{c=stop}"')],
    ['a block', skill('setblock{b=tnt} @self')], ['a real explosion', skill('explosion{y=9} @self')], ['a short name of a command', skill('cmd{c=stop} @self')], ['another case', skill('COMMAND{c=stop}')],
    ['a skill inside a skill', skill('skill{s=[ - command{c=stop} ]} @self')], ['a skill inside a target', skill('damage{amount=1} @PIR{r=5;conditions=[ - command{c=stop} ]}')],
    ['a skill after a condition', skill('sound{s=a} @self ?chance{chance=[ - command{c=stop} ]}')], ['two skills in one line', skill('sound{s=a} command{c=stop}')], ['an unknown condition', skill('sound{s=a} ?blocktype{b=a}')],
    ['another mob called', skill('summon{type=wither} @self')], ['another thing thrown', skill('shoot{type=witherskull;damage=1} @trigger')],
    ['a command as an answer', { 'skills/dragon.yml': 'a:\n  Conditions:\n    - chance{chance=1} true cast command{c=stop}\n  Skills:\n    - delay 1\n' }],
    ['skills under another name', { 'mobs/dragon.yml': 'Type: ZOMBIE\nOptions:\n  skills:\n    - command{c=stop}\n' }], ['a skill among the settings', { 'mobs/dragon.yml': 'Type: ZOMBIE\nDrops:\n  - command{c=stop}\n' }],
    ['an unknown setting', { 'mobs/dragon.yml': 'Type: ZOMBIE\nTriggers: a\n' }], ['another mob in the file', { 'mobs/dragon.yml': 'cow:\n  Type: COW\n' }], ['a Java object', { 'mobs/dragon.yml': 'Type: !!java.net.URL [ "http://a" ]\n' }],
    ['broken YAML', { 'mobs/dragon.yml': 'a: [' }],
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

describe('mobs of the builder', () => {
  // Made by the generator of the site: every action, event, condition, way to move, phase, pack and ready mob between them.
  const made = JSON.parse(readFileSync('tests/fixtures/site-mobs.json', 'utf8')) as { id: string; files: Record<string, string> }[]
  it('all of them are accepted, and together they use every mechanic of the list', () => {
    for (const { id, files: yml } of made) expect(() => checkMobFiles(id, readStoredZip(storedZip({ 'mc-world.json': '{}', 'model.bbmodel': '{}', ...yml }))), id).not.toThrow()
    const text = JSON.stringify(made)
    for (const name of MECHANICS) expect(text, name).toMatch(new RegExp(`'${name}[ {]`))
    for (const name of CONDITIONS) expect(text, name).toContain(`${name}{`)
    for (const name of TARGETERS) expect(text, name).toMatch(new RegExp(`@${name}\\b`))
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

/** The Java of the computer; runners of CI always have one. */
const java = process.env['JAVA_HOME'] ? join(process.env['JAVA_HOME'], 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : null
const hasJava = java !== null && existsSync(java)

/** A real JVM opens the data pack the way Minecraft does and keeps it open until told otherwise. */
async function holder(zip: string) {
  const jvm = spawn(java!, ['tests/fixtures/HoldZip.java', zip], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines: string[] = [], waiting: ((line: string) => void)[] = []
  createInterface({ input: jvm.stdout }).on('line', (line) => { const next = waiting.shift(); if (next) next(line); else lines.push(line) })
  const line = () => lines.length ? Promise.resolve(lines.shift()!) : new Promise<string>((r) => waiting.push(r))
  expect(await line()).toBe('open')
  return { say: async (word: string) => { jvm.stdin.write(`${word}\n`); return line() }, end: async () => { if (jvm.exitCode === null) { jvm.kill(); await once(jvm, 'exit') } } }
}

describe('a data pack a working server holds open', () => {
  it.runIf(process.env['CI'] && process.platform === 'win32')('is checked with a real Java on Windows', () => expect(hasJava).toBe(true))

  it.runIf(hasJava)('is replaced and read anew, and removed when the server lets it go', async () => {
    const dir = await folder(), text = (value: string) => storedZip({ 'pack.mcmeta': '{}', 'data/ns/function/start.mcfunction': value })
    await files.putDatapack(dir, 'world', 'castle', text('say one, and much longer than the next one'))
    const place = join(dir, 'world/datapacks/castle.zip'), server = await holder(place)
    try {
      await files.putDatapack(dir, 'world', 'castle', text('say two'))
      expect(await readdir(join(dir, 'world/datapacks'))).toEqual(['castle.zip'])
      expect(await readFile(place)).toEqual(text('say two'))
      expect(await server.say('reload')).toBe('say two')
      // Windows does not delete an open file: the launcher waits, and says so when the wait is over.
      if (process.platform === 'win32') await expect(files.removeDatapack(dir, 'world', 'castle', 300)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
      const removed = files.removeDatapack(dir, 'world', 'castle')
      await new Promise((r) => setTimeout(r, 300))
      await server.say('close')
      expect(await removed).toBe(true)
      expect(await readdir(join(dir, 'world/datapacks'))).toEqual([])
    } finally {
      await server.end()
    }
  }, 60_000)
})
