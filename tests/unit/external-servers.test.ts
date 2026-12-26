import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TAG, nbtByte, nbtString, readNbt, writeNbt } from '../../src/adapters/minecraft/nbt'
import type { NbtTag } from '../../src/adapters/minecraft/nbt'
import { FileServersDat, readItems } from '../../src/adapters/minecraft/serversDat'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import type { ServerPing } from '../../src/core/ports'
import { ExternalServers } from '../../src/core/services/ExternalServers'
import type { ExternalServersDeps } from '../../src/core/services/ExternalServers'
import { splitAddress } from '../../src/shared/servers'
import { spyLogger } from '../helpers/testDeps'

type Entry = [ip: string, name: string, hidden?: boolean]
const MINE: Entry[] = [['mine.example', '§aМой'], ['hidden.example', 'Minecraft Server', true], ['127.0.0.1:44444', 'К другу'], ['second.example:25570', 'Второй']]

const pong = (address: string, over: Partial<ServerPing> = {}): ServerPing => ({ protocol: 774, versionName: '1.21.11', players: { online: 1, max: 20 }, icon: null, checksLicense: false, target: splitAddress(address), ...over })

let dir: string, store: MemoryStore, now: number, active: boolean, selected: string, reserved: string[]
let ping: ReturnType<typeof vi.fn<ExternalServersDeps['ping']>>, play: ReturnType<typeof vi.fn<ExternalServersDeps['play']>>
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mcwl-ext-'))
  store = new MemoryStore()
  now = 1_000_000; active = false; selected = '26.3'; reserved = []
  ping = vi.fn<ExternalServersDeps['ping']>(async (address) => pong(address))
  play = vi.fn<ExternalServersDeps['play']>(async () => undefined)
})

/** The launcher, as after a (re)start. */
async function start(): Promise<ExternalServers> {
  const service = new ExternalServers({
    store, file: new FileServersDat(), ping, play, releases: async () => ['26.4', '26.3', '1.21.11', '1.21.1', '1.19.4', '1.8.9'],
    selectedVersion: () => selected, gameDir: () => dir, reserved: () => reserved, gameActive: () => active, clock: { now: () => now }, logger: spyLogger(),
  })
  await service.sync()
  return service
}
const dat = () => join(dir, 'servers.dat')
/** The game writes its list: the shown entries, then the hidden ones. */
function gameWrites(entries: Entry[]): void {
  const value = [...entries.filter((e) => !e[2]), ...entries.filter((e) => e[2])].map(([ip, name, hidden]): NbtTag =>
    ({ type: TAG.Compound, value: new Map([['hidden', nbtByte(hidden ? 1 : 0)], ['ip', nbtString(ip)], ['name', nbtString(name)]]) }))
  writeFileSync(dat(), writeNbt(new Map([['servers', { type: TAG.List, elementType: TAG.Compound, value }]])))
}
const inGame = () => readItems(readNbt(new Uint8Array(readFileSync(dat()))).root).map((i) => i.address)
const shown = (s: ExternalServers) => s.state().servers.map((x) => x.address)
const server = (s: ExternalServers, address: string) => s.state().servers.find((x) => x.address === address)!

describe('the two lists', () => {
  it('servers of the game appear by themselves, without hidden, MC World and tunnel entries; the file is not touched', async () => {
    reserved = ['world.example']
    gameWrites([['World.example:25565', 'MC World'], ...MINE])
    const before = readFileSync(dat())
    const s = await start()
    expect(s.state().servers.map((x) => [x.address, x.name])).toEqual([['mine.example', 'Мой'], ['second.example:25570', 'Второй']])
    expect(s.state()).toMatchObject({ loading: false, failed: false })
    expect(readFileSync(dat())).toEqual(before)
  })

  it('a server added in the launcher goes to the end of the game list and nothing else moves', async () => {
    gameWrites(MINE)
    const before = inGame()
    const s = await start()
    await s.add(' New.example:25565 ')
    expect(inGame()).toEqual([...before, 'new.example'])
    expect(shown(s)).toEqual(['mine.example', 'second.example:25570', 'new.example'])
    await expect(s.add('NEW.example')).rejects.toMatchObject({ code: 'SERVER_EXISTS' })
    await expect(s.add('mine.example')).rejects.toMatchObject({ code: 'SERVER_EXISTS' })
    await expect(s.add('a b')).rejects.toMatchObject({ code: 'SERVER_ADDRESS_INVALID' })
    expect(shown(await start())).toEqual(shown(s))
  })

  it('an MC World address is refused, and one that becomes MC World later leaves the tab', async () => {
    const s = await start()
    await s.add('a.example')
    reserved = ['a.example', 'b.example']
    await expect(s.add('b.example')).rejects.toMatchObject({ code: 'SERVER_EXISTS' })
    await s.sync()
    expect(shown(s)).toEqual([])
    expect(inGame()).toEqual(['a.example']) // the business of the MC World sync
  })

  it('this computer is shown only when the player typed it', async () => {
    gameWrites(MINE)
    const s = await start()
    await s.add('127.0.0.1:25599')
    expect(shown(s)).toContain('127.0.0.1:25599')
    expect(shown(s)).not.toContain('127.0.0.1:44444')
  })

  it('removed in the launcher: gone from the game, and it does not come back after a restart or a launch', async () => {
    gameWrites(MINE)
    const s = await start()
    await s.add('new.example')
    await s.remove('new.example')
    await s.remove('mine.example')
    expect(inGame()).toEqual(['127.0.0.1:44444', 'second.example:25570', 'hidden.example'])
    const again = await start()
    await again.sync(true)
    expect(shown(again)).toEqual(['second.example:25570'])
    await expect(again.remove('mine.example')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('removed in the game: gone from the launcher, and it is not written again', async () => {
    gameWrites(MINE)
    const s = await start()
    await s.add('new.example')
    gameWrites(MINE)
    s.gameEnded()
    await s.sync()
    expect(shown(s)).toEqual(['mine.example', 'second.example:25570'])
    await (await start()).sync(true)
    expect(inGame()).not.toContain('new.example')
  })

  it('removed while the game runs: hidden at once, taken out of the file when the game ends, even though the game wrote it again', async () => {
    gameWrites(MINE)
    const s = await start()
    active = true
    const before = readFileSync(dat())
    await s.remove('mine.example')
    expect(shown(s)).toEqual(['second.example:25570'])
    expect(readFileSync(dat())).toEqual(before)
    gameWrites(MINE)
    active = false
    s.gameEnded()
    await s.sync()
    expect(inGame()).not.toContain('mine.example')
  })

  it('added while the game runs: written when the game ends; removed and added again stays', async () => {
    gameWrites(MINE)
    const s = await start()
    active = true
    await s.add('new.example')
    await s.remove('mine.example')
    await s.add('mine.example')
    gameWrites(MINE)
    active = false
    await s.sync()
    expect(inGame()).toEqual(['mine.example', '127.0.0.1:44444', 'second.example:25570', 'hidden.example', 'new.example'])
    expect(shown(s)).toEqual(['mine.example', 'second.example:25570', 'new.example'])
  })

  it('added to the game again by the player after a removal: it is there again', async () => {
    gameWrites(MINE)
    const s = await start()
    await s.remove('mine.example')
    gameWrites(MINE)
    await s.sync()
    expect(shown(s)).toContain('mine.example')
  })

  it('a missing file is not a removal: another or a cleaned game folder gets the launcher servers', async () => {
    const s = await start()
    await s.add('new.example')
    rmSync(dat())
    await s.sync()
    expect(inGame()).toEqual(['new.example'])
    dir = mkdtempSync(join(tmpdir(), 'mcwl-ext2-'))
    await s.sync()
    expect(inGame()).toEqual(['new.example'])
  })

  it('a damaged file is left alone; the launcher servers still work, and it recovers', async () => {
    const s = await start()
    await s.add('new.example')
    writeFileSync(dat(), 'garbage')
    const again = await start()
    expect(again.state()).toMatchObject({ failed: true, loading: false, servers: [{ address: 'new.example' }] })
    expect(readFileSync(dat(), 'utf8')).toBe('garbage')
    gameWrites([...MINE, ['new.example', 'new.example']])
    await again.sync()
    expect(again.state().failed).toBe(false)
    expect(shown(again)).toHaveLength(3)
  })

  it('a name follows both ways; a rename while the game runs is not lost', async () => {
    gameWrites(MINE)
    const s = await start()
    active = true
    await s.update('mine.example', 'Дом', null)
    expect(server(s, 'mine.example').name).toBe('Дом')
    gameWrites(MINE)
    active = false
    await s.sync()
    expect(readItems(readNbt(new Uint8Array(readFileSync(dat()))).root)[0]).toMatchObject({ address: 'mine.example', name: 'Дом' })
    gameWrites([['mine.example', 'Из игры']])
    await s.sync()
    expect(server(s, 'mine.example').name).toBe('Из игры')
  })

  it('a damaged store is an empty one', async () => {
    store.set('externalServers', { own: [{ ip: '--bad', name: 'x' }, 5], known: [], folders: { [dir]: { written: 'x', removed: [1], renamed: null } } })
    expect((await start()).state().servers).toEqual([])
  })
})

describe('status', () => {
  it('answers fill the row; a silent server keeps the version it had before', async () => {
    gameWrites(MINE)
    const s = await start()
    expect(server(s, 'mine.example')).toMatchObject({ status: 'checking', version: null })
    await s.refresh(false)
    expect(server(s, 'mine.example')).toMatchObject({ status: 'online', version: '1.21.11', pinned: false, players: { online: 1, max: 20 } })
    ping.mockRejectedValue(new Error('silent'))
    await s.refresh(true)
    expect(server(s, 'mine.example')).toMatchObject({ status: 'offline', version: '1.21.11', players: null })
    const again = await start()
    expect(server(again, 'mine.example')).toMatchObject({ status: 'checking', version: '1.21.11' })
  })

  it('polls moderately: a fresh answer is not asked for again unless the player wants it', async () => {
    gameWrites(MINE)
    const s = await start()
    await s.refresh(false)
    await s.refresh(false)
    expect(ping).toHaveBeenCalledTimes(2)
    now += 60_000
    await s.refresh(false)
    expect(ping).toHaveBeenCalledTimes(4)
    await s.refresh(true)
    expect(ping).toHaveBeenCalledTimes(6)
  })

  it('at most six questions at a time, one per server', async () => {
    gameWrites(Array.from({ length: 20 }, (_, i): Entry => [`s${i}.example`, `S${i}`]))
    let open = 0, most = 0
    ping.mockImplementation(async (address) => {
      most = Math.max(most, ++open)
      await new Promise((r) => setTimeout(r, 1))
      open--
      return pong(address)
    })
    const s = await start()
    await s.refresh(true)
    expect(ping).toHaveBeenCalledTimes(20)
    expect(most).toBe(6)
  })
})

describe('playing', () => {
  it('one click asks the server and starts its version; the last played server comes first, also after a restart', async () => {
    gameWrites(MINE)
    const s = await start()
    await s.play('second.example:25570')
    expect(ping).toHaveBeenCalledExactlyOnceWith('second.example:25570', 777)
    expect(play).toHaveBeenCalledExactlyOnceWith({ host: 'second.example', port: 25570 }, '1.21.11')
    expect(shown(s)).toEqual(['second.example:25570', 'mine.example'])
    now += 1
    await s.play('mine.example')
    expect(shown(await start())).toEqual(['mine.example', 'second.example:25570'])
    expect(inGame()[0]).toBe('mine.example')
  })

  it('a chosen version is remembered and wins; «automatic» takes it back', async () => {
    gameWrites(MINE)
    const s = await start()
    await s.update('mine.example', 'Мой', '1.21.1')
    const again = await start()
    await again.play('mine.example')
    expect(play).toHaveBeenLastCalledWith({ host: 'mine.example', port: 25565 }, '1.21.1')
    expect(server(again, 'mine.example')).toMatchObject({ version: '1.21.1', autoVersion: '1.21.11', pinned: true })
    await again.update('mine.example', 'Мой', null)
    expect(server(again, 'mine.example')).toMatchObject({ version: '1.21.11', pinned: false })
    await expect(again.update('mine.example', 'Мой', '../x')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('a silent server is tried with the version it had, an unknown one with the selected version', async () => {
    gameWrites(MINE)
    const s = await start()
    await s.refresh(true)
    ping.mockRejectedValue(new Error('silent'))
    now += 60_000
    await s.play('mine.example')
    expect(play).toHaveBeenLastCalledWith(expect.anything(), '1.21.11')
    await s.add('new.example')
    await s.play('new.example')
    expect(play).toHaveBeenLastCalledWith(expect.anything(), '26.3')
  })

  it('1.20+ gets the typed address, an older game the one from the SRV record', async () => {
    gameWrites(MINE)
    const target = { host: 'node.example', port: 30001 }
    ping.mockResolvedValue(pong('mine.example', { target }))
    const s = await start()
    await s.play('mine.example')
    expect(play).toHaveBeenLastCalledWith({ host: 'mine.example', port: 25565 }, '1.21.11')
    await s.update('mine.example', 'Мой', '1.8.9')
    await s.play('mine.example')
    expect(play).toHaveBeenLastCalledWith(target, '1.8.9')
  })

  it('starts nothing for an unknown address, twice at once or while the game runs; a failed start frees the button', async () => {
    gameWrites(MINE)
    const s = await start()
    await expect(s.play('other.example')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const first = s.play('mine.example')
    expect(server(s, 'mine.example').joining).toBe(true)
    await expect(s.play('second.example:25570')).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await first
    play.mockRejectedValueOnce(new Error('no'))
    await expect(s.play('second.example:25570')).rejects.toThrow('no')
    expect(server(s, 'second.example:25570').joining).toBe(false)
    expect(shown(s)[0]).toBe('mine.example')
    active = true
    await expect(s.play('mine.example')).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    expect(play).toHaveBeenCalledTimes(2)
  })
})

describe('the licence', () => {
  const target = { host: 'mine.example', port: 25565 }
  async function game(s: ExternalServers, line: string, joined: string[]): Promise<void> {
    await s.play('mine.example')
    s.gameLine(line, target)
    s.gameJoined(new Set(joined))
  }
  const CONNECTING = '[23:48:08] [Render thread/INFO]: Connecting to mine.example, 25565'

  it('a server that says it checks the licence is marked before the start', async () => {
    gameWrites(MINE)
    ping.mockImplementation(async (address) => pong(address, { checksLicense: address === 'mine.example' }))
    const s = await start()
    await s.refresh(true)
    expect(s.state().servers.map((x) => x.checksLicense)).toEqual([true, false])
  })

  it('a refused join is remembered until the next try', async () => {
    gameWrites(MINE)
    const s = await start()
    await game(s, CONNECTING, [])
    expect(server(s, 'mine.example').refused).toBe(true)
    expect(server(await start(), 'mine.example').refused).toBe(true)
    await s.play('mine.example')
    expect(server(s, 'mine.example').refused).toBe(false)
  })

  it('no note when the player got in, or when the game never came to connecting', async () => {
    gameWrites(MINE)
    const s = await start()
    await game(s, 'Loading Minecraft 1.21.11', [])
    expect(server(s, 'mine.example').refused).toBe(false)
    await game(s, CONNECTING, ['mine.example', 'other.example'])
    expect(server(s, 'mine.example').refused).toBe(false)
  })

  it('a server that let the player in before had another reason, unless it says that it checks the licence', async () => {
    gameWrites(MINE)
    const s = await start()
    await game(s, CONNECTING, ['mine.example'])
    await game(s, CONNECTING, [])
    expect(server(s, 'mine.example').refused).toBe(false)
    ping.mockResolvedValue(pong('mine.example', { checksLicense: true }))
    now += 60_000
    await game(s, CONNECTING, [])
    expect(server(s, 'mine.example').refused).toBe(true)
  })

  it('a plain game says nothing about servers', async () => {
    gameWrites(MINE)
    const s = await start()
    s.gameLine(CONNECTING, undefined)
    s.gameJoined(new Set())
    expect(s.state().servers.some((x) => x.refused)).toBe(false)
  })
})
