import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NbtError, TAG, decodeModifiedUtf8, encodeModifiedUtf8, readNbt, writeNbt } from '../../src/adapters/minecraft/nbt'
import type { NbtCompound, NbtTag } from '../../src/adapters/minecraft/nbt'
import { FileServersDat, applyEdit, mergeServersDat, readItems } from '../../src/adapters/minecraft/serversDat'

const str = (value: string): NbtTag => ({ type: TAG.String, value })
const byte = (value: number): NbtTag => ({ type: TAG.Byte, value })

/** An entry the way the game writes it (1.20+): hidden, ip, name, optional icon and acceptTextures. */
function entry(ip: string, name: string, extra: [string, NbtTag][] = []): NbtTag {
  return { type: TAG.Compound, value: new Map<string, NbtTag>([['hidden', byte(0)], ['ip', str(ip)], ['name', str(name)], ...extra]) }
}
function file(...entries: NbtTag[]): NbtCompound {
  return new Map([['servers', { type: TAG.List, elementType: TAG.Compound, value: entries }]])
}
function rows(root: NbtCompound): { ip: string; name: string; keys: string[] }[] {
  const list = root.get('servers')
  if (list?.type !== TAG.List) throw new Error('no list')
  return list.value.map((e) => {
    if (e.type !== TAG.Compound) throw new Error('not a compound')
    const v = e.value
    return { ip: (v.get('ip') as { value: string }).value, name: (v.get('name') as { value: string }).value, keys: [...v.keys()] }
  })
}

describe('NBT codec', () => {
  it('round-trips every tag type byte for byte', () => {
    const root: NbtCompound = new Map<string, NbtTag>([
      ['b', byte(-5)],
      ['s', { type: TAG.Short, value: -1234 }],
      ['i', { type: TAG.Int, value: 2_000_000_000 }],
      ['l', { type: TAG.Long, value: -9_000_000_000_000n }],
      ['f', { type: TAG.Float, value: 1.5 }],
      ['d', { type: TAG.Double, value: Math.PI }],
      ['ba', { type: TAG.ByteArray, value: Int8Array.from([-1, 0, 127]) }],
      ['str', str('Привет, мир 🙂 \u0000 end')],
      ['emptyList', { type: TAG.List, elementType: TAG.End, value: [] }],
      ['ints', { type: TAG.List, elementType: TAG.Int, value: [{ type: TAG.Int, value: 1 }, { type: TAG.Int, value: 2 }] }],
      ['nested', { type: TAG.Compound, value: new Map([['x', str('y')]]) }],
      ['ia', { type: TAG.IntArray, value: Int32Array.from([1, -2]) }],
      ['la', { type: TAG.LongArray, value: BigInt64Array.from([1n, -2n]) }],
    ])
    const bytes = writeNbt(root, 'root')
    const back = readNbt(bytes)
    expect(back.name).toBe('root')
    expect(back.root).toEqual(root)
    expect(writeNbt(back.root, back.name)).toEqual(bytes)
  })

  it('uses Java modified UTF-8: NUL as two bytes, emoji as two 3-byte surrogates', () => {
    expect([...encodeModifiedUtf8('\u0000')]).toEqual([0xc0, 0x80])
    expect(encodeModifiedUtf8('🙂').length).toBe(6)
    expect(decodeModifiedUtf8(encodeModifiedUtf8('Сервер 🙂'))).toBe('Сервер 🙂')
  })

  it('rejects truncated, gzip-compressed and non-compound documents', () => {
    const good = writeNbt(file(entry('a.example', 'A')))
    expect(() => readNbt(good.subarray(0, good.length - 3))).toThrow(NbtError)
    expect(() => readNbt(Uint8Array.from([0x1f, 0x8b, 8, 0]))).toThrow(NbtError)
    expect(() => readNbt(Uint8Array.from([8, 0, 0, 0, 0]))).toThrow(NbtError)
    expect(() => readNbt(Uint8Array.from([...good, 0]))).toThrow(NbtError)
  })
})

describe('mergeServersDat', () => {
  const site = [
    { name: 'MC World: Выживание', ip: 'play.mc-world.example' },
    { name: 'Креатив', ip: 'creative.mc-world.example:25570' },
  ]

  it('creates the list when there is no file: our servers in the site order', () => {
    const { root, managed } = mergeServersDat(null, site, [])
    expect(rows(root).map((r) => [r.ip, r.name])).toEqual([
      ['play.mc-world.example', 'MC World: Выживание'],
      ['creative.mc-world.example:25570', 'Креатив'],
    ])
    expect(managed).toEqual(['play.mc-world.example', 'creative.mc-world.example:25570'])
  })

  it("keeps the player's own servers, in their order, after ours", () => {
    const existing = file(entry('my.friend.example', 'Друг'), entry('hypixel.example:25566', 'Big'))
    const { root } = mergeServersDat(existing, site, [])
    expect(rows(root).map((r) => r.ip)).toEqual(['play.mc-world.example', 'creative.mc-world.example:25570', 'my.friend.example', 'hypixel.example:25566'])
  })

  it('updates our entry in place: new name, keeps icon and resource-pack choice, makes a hidden quick-play entry visible', () => {
    const icon: [string, NbtTag] = ['icon', str('iVBORw0K')]
    const textures: [string, NbtTag] = ['acceptTextures', byte(1)]
    const existing = file({ type: TAG.Compound, value: new Map<string, NbtTag>([['hidden', byte(1)], ['ip', str('PLAY.mc-world.example:25565')], ['name', str('old')], icon, textures]) })
    const { root } = mergeServersDat(existing, site, ['play.mc-world.example'])
    const list = root.get('servers') as Extract<NbtTag, { type: 9 }>
    const ours = (list.value[0] as Extract<NbtTag, { type: 10 }>).value
    expect(ours.get('name')).toEqual(str('MC World: Выживание'))
    expect(ours.get('ip')).toEqual(str('play.mc-world.example'))
    expect(ours.get('icon')).toEqual(icon[1])
    expect(ours.get('acceptTextures')).toEqual(textures[1])
    expect(ours.get('hidden')).toEqual(byte(0))
    expect(rows(root)).toHaveLength(2)
  })

  it('identifies our servers by address: case and the default port do not matter, duplicates collapse to one', () => {
    const existing = file(entry('Play.MC-World.example', 'a'), entry('play.mc-world.example:25565', 'b'), entry('mine.example', 'mine'))
    const { root } = mergeServersDat(existing, site, [])
    expect(rows(root).map((r) => r.ip)).toEqual(['play.mc-world.example', 'creative.mc-world.example:25570', 'mine.example'])
  })

  it('removes servers we wrote before that the site no longer lists, but never a server the player added', () => {
    const existing = file(entry('old.mc-world.example', 'Старый'), entry('mine.example', 'Мой'), entry('play.mc-world.example', 'MC'))
    const { root, managed } = mergeServersDat(existing, [site[0]!], ['old.mc-world.example', 'play.mc-world.example'])
    expect(rows(root).map((r) => r.ip)).toEqual(['play.mc-world.example', 'mine.example'])
    expect(managed).toEqual(['play.mc-world.example'])
  })

  it('an empty site list removes only ours', () => {
    const existing = file(entry('play.mc-world.example', 'MC'), entry('mine.example', 'Мой'))
    const { root, managed } = mergeServersDat(existing, [], ['play.mc-world.example'])
    expect(rows(root).map((r) => r.ip)).toEqual(['mine.example'])
    expect(managed).toEqual([])
  })

  it('keeps other root keys and refuses a file whose servers tag is not a list of entries', () => {
    const existing: NbtCompound = new Map<string, NbtTag>([...file(), ['future', str('x')]])
    expect(mergeServersDat(existing, site, []).root.get('future')).toEqual(str('x'))
    expect(() => mergeServersDat(new Map([['servers', str('nope')]]), site, [])).toThrow(NbtError)
  })
})

describe('the player\'s part of the list', () => {
  const hidden = (ip: string) => ({ type: TAG.Compound, value: new Map<string, NbtTag>([['hidden', byte(1)], ['ip', str(ip)], ['name', str('Minecraft Server')]]) }) as NbtTag
  const none = { remove: [], rename: new Map<string, string>(), add: [] }

  it('reads what the player has; addresses the launcher cannot join stay unknown', () => {
    const items = readItems(file(entry('Mine.example:25565', '§aМой', [['icon', str('not a png')]]), hidden('direct.example'), entry('[::1]:25565', 'IPv6'), entry('-Dx=y', 'bad')))
    expect(items).toEqual([
      { address: 'mine.example', name: '§aМой', hidden: false, icon: null },
      { address: 'direct.example', name: 'Minecraft Server', hidden: true, icon: null },
      { address: null, name: 'IPv6', hidden: false, icon: null },
      { address: null, name: 'bad', hidden: false, icon: null },
    ])
  })

  it('changes only the named entries: the others keep their order and every key', () => {
    const extra: [string, NbtTag][] = [['icon', str('iVBORw0K')], ['acceptTextures', byte(1)], ['future', str('x')]]
    const before = file(entry('a.example', 'A', extra), entry('gone.example', 'G'), entry('[::1]', 'IPv6'), hidden('gone.example:25565'), entry('b.example', 'B', extra), entry('b.example', 'B2'))
    const after = applyEdit(before, { remove: ['gone.example'], rename: new Map([['b.example', 'Новый']]), add: [{ name: 'C', ip: 'c.example' }] })
    expect(rows(after).map((r) => [r.ip, r.name])).toEqual([['a.example', 'A'], ['[::1]', 'IPv6'], ['b.example', 'Новый'], ['b.example', 'B2'], ['c.example', 'C']])
    expect(rows(after)[2]!.keys).toEqual(['hidden', 'ip', 'name', 'icon', 'acceptTextures', 'future'])
    expect(rows(before)).toHaveLength(6)
    expect(writeNbt(applyEdit(before, none))).toEqual(writeNbt(before))
  })

  it('adding a server that is there as a hidden entry shows that entry', () => {
    const after = applyEdit(file(hidden('c.example'), entry('a.example', 'A')), { ...none, add: [{ name: 'C', ip: 'c.example' }] })
    expect(readItems(after)).toMatchObject([{ address: 'c.example', name: 'C', hidden: false }, { address: 'a.example' }])
  })
})

describe('FileServersDat', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'mcwl-serversdat-'))
  const site = [{ name: 'MC World', ip: 'play.mc-world.example' }]

  it('creates servers.dat that reads back as the game expects (uncompressed, unnamed root)', async () => {
    const d = dir()
    const r = await new FileServersDat().sync(d, site, [])
    expect(r).toEqual({ managed: ['play.mc-world.example'], changed: true })
    const back = readNbt(new Uint8Array(readFileSync(join(d, 'servers.dat'))))
    expect(back.name).toBe('')
    expect(rows(back.root).map((x) => x.ip)).toEqual(['play.mc-world.example'])
    expect(existsSync(join(d, 'servers.dat_old'))).toBe(false)
  })

  it("merges into an existing file, keeps a servers.dat_old backup and the player's servers", async () => {
    const d = dir()
    const before = writeNbt(file(entry('mine.example', 'Мой')))
    writeFileSync(join(d, 'servers.dat'), before)
    await new FileServersDat().sync(d, site, [])
    expect(readFileSync(join(d, 'servers.dat_old'))).toEqual(Buffer.from(before))
    expect(rows(readNbt(new Uint8Array(readFileSync(join(d, 'servers.dat')))).root).map((x) => x.ip)).toEqual(['play.mc-world.example', 'mine.example'])
  })

  it('does not rewrite the file when nothing changed, and does not create one for an empty list', async () => {
    const d = dir()
    await new FileServersDat().sync(d, site, [])
    const mtime = statSync(join(d, 'servers.dat')).mtimeMs
    expect(await new FileServersDat().sync(d, site, ['play.mc-world.example'])).toMatchObject({ changed: false })
    expect(statSync(join(d, 'servers.dat')).mtimeMs).toBe(mtime)
    const empty = dir()
    expect(await new FileServersDat().sync(empty, [], [])).toMatchObject({ changed: false })
    expect(existsSync(join(empty, 'servers.dat'))).toBe(false)
  })

  it('leaves a damaged servers.dat untouched and rejects', async () => {
    const d = dir()
    writeFileSync(join(d, 'servers.dat'), 'not nbt at all')
    await expect(new FileServersDat().sync(d, site, [])).rejects.toThrow()
    expect(readFileSync(join(d, 'servers.dat'), 'utf8')).toBe('not nbt at all')
  })

  it('edit: null only reads, no change writes nothing, changes made at the same time do not undo each other', async () => {
    const d = dir(), dat = new FileServersDat()
    expect(await dat.edit(d, (items) => { expect(items).toBeNull(); return null })).toBeNull()
    expect(existsSync(join(d, 'servers.dat'))).toBe(false)
    const add = (ip: string) => dat.edit(d, () => ({ remove: [], rename: new Map(), add: [{ name: ip, ip }] }))
    await Promise.all([add('a.example'), dat.sync(d, site, []), add('b.example')])
    const items = await dat.edit(d, () => ({ remove: [], rename: new Map(), add: [] }))
    expect(items!.map((i) => i.address)).toEqual(['play.mc-world.example', 'a.example', 'b.example'])
  })

  it('edit: a damaged file is not touched, not even by the next change', async () => {
    const d = dir(), dat = new FileServersDat()
    writeFileSync(join(d, 'servers.dat'), 'not nbt at all')
    for (let i = 0; i < 2; i++) await expect(dat.edit(d, () => ({ remove: [], rename: new Map(), add: site }))).rejects.toThrow()
    expect(readFileSync(join(d, 'servers.dat'), 'utf8')).toBe('not nbt at all')
  })
})
