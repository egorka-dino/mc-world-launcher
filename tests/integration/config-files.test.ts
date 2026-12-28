import { createHash } from 'node:crypto'
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ConfigFiles, ownerOf } from '../../src/adapters/config/configFiles'
import type { ConfigOwner, ConfigPlace } from '../../src/core/services/Addons'
import { MAX_CONFIG_BYTES } from '../../src/shared/configs'

const windows = process.platform === 'win32'
const owner = (key: string, name: string, more: Partial<ConfigOwner> = {}): ConfigOwner => ({ key, ids: [name.toLowerCase()], name, enabled: true, ...more })

async function setup(files: Record<string, string | Buffer> = {}, base: ConfigPlace['base'] = 'plugins', owners: ConfigOwner[] = [owner('Chunky.jar', 'Chunky')]) {
  const root = await mkdtemp(join(tmpdir(), 'mcwl-configs-')), dir = join(root, 'server'), store = join(root, 'previous')
  const put = async (path: string, content: string | Buffer) => { await mkdir(dirname(join(dir, path)), { recursive: true }); await writeFile(join(dir, path), content) }
  await mkdir(dir)
  for (const [path, content] of Object.entries(files)) await put(path, content)
  const configs = new ConfigFiles(store, 50), place: ConfigPlace = { dir, base, owners }
  return {
    root, dir, store, place, configs, put, at: (path: string) => join(dir, path),
    text: (path: string) => readFile(join(dir, path), 'utf8'),
    list: async () => Object.fromEntries((await configs.list(place)).map((entry) => [entry.path, entry.owner])),
    read: (path: string) => configs.read(place, path),
    save: async (path: string, text: string, force = false, revision?: string) => configs.save(place, path, text, revision ?? (await configs.read(place, path)).revision, force),
  }
}
const FILE = 'plugins/Chunky/config.yml'

describe('whose settings', () => {
  it('of Paper: the folder with the name of the plugin, and only it', async () => {
    const m = await setup({
      'plugins/Chunky/config.yml': 'a: 1', 'plugins/Chunky/lang/ru.yml': 'a: 1', 'plugins/chunkyborder/config.yml': 'a: 1', 'plugins/My_Plugin/x.json': '{}', 'plugins/lonely.yml': 'a: 1', 'plugins/Two/a.conf': '',
      'plugins/Chunky/data.db': 'x', 'plugins/Chunky.jar': 'x', 'plugins/.paper-remapped/a.yml': 'a: 1', 'server.properties': 'a=1', 'config/paper-global.yml': 'a: 1',
    }, 'plugins', [owner('Chunky.jar', 'Chunky'), owner('My Plugin.jar', 'My Plugin'), owner('two-1.jar', 'Two', { enabled: false }), owner('two-2.jar', 'Two')])
    expect(await m.list()).toEqual({
      'plugins/Chunky/config.yml': 'Chunky.jar', 'plugins/Chunky/lang/ru.yml': 'Chunky.jar', 'plugins/My_Plugin/x.json': 'My Plugin.jar', 'plugins/Two/a.conf': 'two-2.jar',
      'plugins/chunkyborder/config.yml': null, 'plugins/lonely.yml': null,
    })
    expect((await m.configs.list(m.place)).map(({ path }) => path).at(-1)).toBe('plugins/Chunky/lang/ru.yml')
  })

  it('of Fabric: the id or the name of the mod, never a guess', () => {
    const owners = [
      owner('sodium', 'Sodium'), owner('extra', 'Sodium Extra', { ids: ['sodium-extra'] }), owner('voice', 'Simple Voice Chat', { ids: ['voicechat'] }),
      owner('a', 'Same', { ids: ['one'] }), owner('b', 'Same', { ids: ['two'] }), owner('iskorka', 'Искорка', { files: [{ path: 'config/spark.yaml', format: 'yaml', title: 'Настройки' }] }),
    ]
    const of = (path: string) => ownerOf(path, { base: 'config', owners })?.key ?? null
    expect(Object.fromEntries(['sodium-options.json', 'sodium-mixins.properties', 'sodium-extra.properties', 'sodium_extra-options.json', 'voicechat/voicechat-client.properties', 'simple-voice-chat.toml', 'sodiumish.json', 'my-sodium.json', 'same.toml', 'fabric/indigo.properties', 'spark.yaml', 'options.json'].map((path) => [path, of(`config/${path}`)]))).toEqual({
      'sodium-options.json': 'sodium', 'sodium-mixins.properties': 'sodium', 'sodium-extra.properties': 'extra', 'sodium_extra-options.json': 'extra', 'voicechat/voicechat-client.properties': 'voice', 'simple-voice-chat.toml': 'voice',
      'sodiumish.json': null, 'my-sodium.json': null, 'same.toml': null, 'fabric/indigo.properties': null, 'spark.yaml': 'iskorka', 'options.json': null,
    })
  })

  it('a promised file is in the list before it is on the disk, and brings its form', async () => {
    const files = [{ path: 'config/spark.yaml', format: 'yaml' as const, title: 'Настройки Искорки', fields: [{ key: 'a', type: 'integer' as const, label: 'А' }] }]
    const m = await setup({}, 'config', [owner('iskorka', 'Искорка', { files })])
    expect(await m.configs.list(m.place)).toEqual([{ path: 'config/spark.yaml', owner: 'iskorka', title: 'Настройки Искорки', exists: false }])
    await expect(m.read('config/spark.yaml')).rejects.toMatchObject({ code: 'CONFIG_UNREADABLE' })
    await m.put('config/spark.yaml', 'a: 1')
    expect(await m.configs.list(m.place)).toEqual([{ path: 'config/spark.yaml', owner: 'iskorka', title: 'Настройки Искорки', exists: true }])
    expect(await m.read('config/spark.yaml')).toMatchObject({ title: 'Настройки Искорки', fields: [{ key: 'a' }] })
  })

  it('what the launcher looks after is not shown and not opened', async () => {
    const m = await setup({ 'plugins/BetterMob/config.yml': 'a: 1' }, 'plugins', [owner('bettermob.jar', 'BetterMob', { locked: true })])
    expect(await m.list()).toEqual({})
    await expect(m.read('plugins/BetterMob/config.yml')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})

describe('saving', () => {
  it('writes, keeps the previous version and changes the two places back and forth', async () => {
    const m = await setup({ [FILE]: 'a: 1 # да\n' })
    if (!windows) await chmod(m.at(FILE), 0o640)
    const first = await m.read(FILE)
    expect(first).toMatchObject({ text: 'a: 1 # да\n', format: 'yaml', previous: false, fields: [] })
    const second = await m.save(FILE, 'a: 2 # да\n')
    expect([second.text, second.previous, await m.text(FILE)]).toEqual(['a: 2 # да\n', true, 'a: 2 # да\n'])
    if (!windows) expect((await stat(m.at(FILE))).mode & 0o777).toBe(0o640)
    const back = await m.configs.restore(m.place, FILE, second.revision)
    expect([back.text, back.previous, await m.text(FILE)]).toEqual(['a: 1 # да\n', true, 'a: 1 # да\n'])
    expect((await m.configs.restore(m.place, FILE, back.revision)).text).toBe('a: 2 # да\n')
    // Nothing beside the file: a plugin could load it.
    expect(await readdir(dirname(m.at(FILE)))).toEqual(['config.yml'])
    const [folder] = await readdir(m.store), [saved] = await readdir(join(m.store, folder!))
    if (!windows) expect((await stat(join(m.store, folder!, saved!))).mode & 0o777).toBe(0o600)
  })

  it('a save without a change does not touch the previous version', async () => {
    const m = await setup({ [FILE]: 'a: 1\n' })
    await m.save(FILE, 'a: 2\n')
    await m.save(FILE, 'a: 2\n')
    expect((await m.configs.restore(m.place, FILE, (await m.read(FILE)).revision)).text).toBe('a: 1\n')
    await expect((await setup({ [FILE]: 'a: 1' })).configs.restore(m.place, FILE, 'x')).rejects.toMatchObject({ code: 'CONFIG_CHANGED' })
  })

  it('a broken file is saved only on purpose, and the error does not quote it', async () => {
    const m = await setup({ [FILE]: 'key: 1\n' })
    const error = await m.save(FILE, 'key: 1\nsecret: "sk-123\n').catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'CONFIG_BROKEN', params: { line: 2 } })
    expect(JSON.stringify(error)).not.toContain('sk-123')
    expect(await m.text(FILE)).toBe('key: 1\n')
    await m.save(FILE, 'key: 1\nsecret: "sk-123\n', true)
    expect(await m.text(FILE)).toContain('sk-123')
  })

  it('never writes over what somebody else has changed or removed', async () => {
    const m = await setup({ [FILE]: 'a: 1\n' }), { revision } = await m.read(FILE)
    await writeFile(m.at(FILE), 'a: 5\n')
    await expect(m.save(FILE, 'a: 2\n', true, revision)).rejects.toMatchObject({ code: 'CONFIG_CHANGED' })
    await expect(m.configs.restore(m.place, FILE, revision)).rejects.toMatchObject({ code: 'CONFIG_CHANGED' })
    expect(await m.text(FILE)).toBe('a: 5\n')
    await rename(m.at(FILE), m.at('plugins/Chunky/gone'))
    await expect(m.save(FILE, 'a: 2\n', true, revision)).rejects.toMatchObject({ code: 'CONFIG_CHANGED' })
    expect(await readdir(dirname(m.at(FILE)))).toEqual(['gone'])
  })

  it('two saves at once: the second one learns about the first', async () => {
    const m = await setup({ [FILE]: 'a: 1\n' }), { revision } = await m.read(FILE)
    const results = await Promise.allSettled([m.save(FILE, 'a: 2\n', false, revision), m.save(FILE, 'a: 3\n', false, revision)])
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected'])
    expect(await m.text(FILE)).toBe('a: 2\n')
  })

  it('keeps the mark at the beginning and the line ends of Windows', async () => {
    const m = await setup({ [FILE]: '\uFEFFa: 1\r\nb: 2\r\n' })
    expect((await m.read(FILE)).text).toBe('a: 1\nb: 2\n')
    await m.save(FILE, 'a: 1\nb: 3\n')
    expect(await m.text(FILE)).toBe('\uFEFFa: 1\r\nb: 3\r\n')
  })
})

describe('nothing outside and nothing unsuitable', () => {
  it('paths', async () => {
    const m = await setup({ [FILE]: 'a: 1', 'server.properties': 'a=1', 'config/paper-global.yml': 'a: 1' })
    const { revision } = await m.read(FILE)
    for (const path of ['../a.yml', 'plugins/../server.properties', 'plugins/../../a.yml', '/etc/hosts.conf', 'server.properties', 'config/paper-global.yml', 'plugins\\Chunky\\config.yml', 'plugins/Chunky.jar']) {
      await expect(m.read(path), path).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(m.save(path, 'a: 2', true, revision), path).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })

  it.skipIf(windows)('links: to a file, to a folder, in place of the whole folder', async () => {
    const m = await setup({ [FILE]: 'a: 1' })
    await writeFile(join(m.root, 'out.yml'), 'secret: 1')
    await symlink(join(m.root, 'out.yml'), m.at('plugins/Chunky/link.yml'))
    await symlink(m.root, m.at('plugins/Chunky/folder'))
    expect(await m.list()).toEqual({ [FILE]: 'Chunky.jar' })
    const revision = createHash('sha256').update('secret: 1').digest('hex')
    for (const path of ['plugins/Chunky/link.yml', 'plugins/Chunky/folder/out.yml']) {
      await expect(m.read(path)).rejects.toMatchObject({ code: 'CONFIG_UNREADABLE' })
      await expect(m.save(path, 'a: 2', true, revision)).rejects.toMatchObject({ code: 'CONFIG_UNREADABLE' })
    }
    const other = await setup({}, 'config')
    await symlink(m.at('plugins'), other.at('config'))
    expect(await other.list()).toEqual({})
    await expect(other.read('config/Chunky/config.yml')).rejects.toMatchObject({ code: 'CONFIG_UNREADABLE' })
    expect(await readFile(join(m.root, 'out.yml'), 'utf8')).toBe('secret: 1')
    // Another name of the same file outside keeps its content: the new one comes in the place of the name.
    await link(join(m.root, 'out.yml'), m.at('plugins/Chunky/hard.yml'))
    await m.save('plugins/Chunky/hard.yml', 'secret: 2')
    expect(await readFile(join(m.root, 'out.yml'), 'utf8')).toBe('secret: 1')
  })

  it('files that are too big, binary or not in UTF-8', async () => {
    const m = await setup({ 'plugins/a.yml': Buffer.alloc(MAX_CONFIG_BYTES + 1, 97), 'plugins/b.yml': 'a\0b', 'plugins/c.yml': Buffer.from([0x61, 0xff, 0xfe]), 'plugins/d.yml': 'a: 1' })
    for (const name of ['a', 'b', 'c', 'none']) await expect(m.read(`plugins/${name}.yml`)).rejects.toMatchObject({ code: 'CONFIG_UNREADABLE' })
    await expect(m.save('plugins/d.yml', 'я'.repeat(MAX_CONFIG_BYTES - 10), true)).rejects.toMatchObject({ code: 'CONFIG_UNREADABLE' })
    expect(await m.text('plugins/d.yml')).toBe('a: 1')
  })
})
