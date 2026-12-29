import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ServerAddons } from '../../src/adapters/hosting/serverAddons'
import { readJar } from '../../src/adapters/hosting/jarInfo'
import { JoinModFiles, arrange, fits } from '../../src/adapters/minecraft/joinMods'
import type { OwnMod } from '../../src/adapters/minecraft/joinMods'
import { Modrinth } from '../../src/adapters/minecraft/modrinth'
import { FriendsService } from '../../src/core/services/FriendsService'
import type { FriendsDeps } from '../../src/core/services/FriendsService'
import { MissingMods } from '../../src/core/services/MissingMods'
import { readFriendMods, writeFriendMods } from '../../src/shared/friendMods'
import type { FriendMod, JoinMods } from '../../src/shared/friendMods'
import type { NetCommand, NetEvent } from '../../src/shared/netWorker'
import { modJar } from '../helpers/jars'

const VERSION = '26.3'
const sha = (bytes: Buffer) => createHash('sha512').update(bytes).digest('hex')
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }

interface Project { jar: Buffer; title?: string; client?: string; needs?: string[]; broken?: boolean }

/** Modrinth with these projects. `down` — it does not answer at all. */
function modrinth(projects: Record<string, Project>, state: { down?: boolean } = {}) {
  const asked: string[] = []
  const version = (id: string, p: Project) => ({
    id: `${id}v1`, project_id: id, version_number: '1.0', version_type: 'release', date_published: '2026-12-01T10:00:00Z', game_versions: [VERSION], loaders: ['fabric'],
    dependencies: (p.needs ?? []).map((project_id) => ({ dependency_type: 'required', project_id, version_id: null })),
    files: [{ url: `https://cdn.modrinth.com/${id}.jar`, filename: `${id}.jar`, size: p.jar.length, primary: true, hashes: { sha512: sha(p.jar) } }],
  })
  const about = (id: string, p: Project) => ({ id, project_id: id, title: p.title ?? id, description: id, downloads: 1, icon_url: null, client_side: p.client ?? 'optional', server_side: 'optional' })
  const source = new Modrinth(async (input, init) => {
    const url = new URL(String(input)), [, , what, id = '', tail] = url.pathname.split('/')
    asked.push(url.pathname)
    if (state.down) return new Response(null, { status: 503 })
    if (url.hostname === 'cdn.modrinth.com') {
      const p = projects[url.pathname.slice(1, -4)]!
      return new Response(p.broken ? Buffer.alloc(p.jar.length) : p.jar)
    }
    if (what === 'version_files') {
      const { hashes } = JSON.parse(String(init?.body)) as { hashes: string[] }
      return Response.json(Object.fromEntries(Object.entries(projects).filter(([, p]) => hashes.includes(sha(p.jar))).map(([key, p]) => [sha(p.jar), version(key, p)])))
    }
    if (what === 'projects') return Response.json((JSON.parse(url.searchParams.get('ids')!) as string[]).map((key) => about(key, projects[key]!)))
    if (what === 'search') {
      const query = url.searchParams.get('query')!.toLowerCase(), hits = Object.entries(projects).filter(([, p]) => p.title?.toLowerCase().startsWith(query))
      return Response.json({ hits: hits.map(([key, p]) => about(key, p)), total_hits: hits.length })
    }
    const p = projects[id]
    if (!p) return new Response(null, { status: 404 })
    return Response.json(tail === 'version' ? [version(id, p)] : about(id, p))
  })
  return { source, asked }
}

const api = modJar('fabric-api', { version: '2.0' })
const map = modJar('xaerominimap', { version: '26.6', name: "Xaero's Minimap", depends: { minecraft: '*', 'fabric-api': '>=1' } })
const PROJECTS: Record<string, Project> = { Api: { jar: api, title: 'Fabric API' }, Map: { jar: map, title: "Xaero's Minimap", needs: ['Api'] } }

async function hostList(jars: Record<string, Buffer>, projects: Record<string, Project>, state?: { down?: boolean }) {
  const dir = await mkdtemp(join(tmpdir(), 'mcwl-host-mods-'))
  await mkdir(join(dir, 'mods'))
  for (const [name, jar] of Object.entries(jars)) await writeFile(join(dir, 'mods', name), jar)
  return (await new ServerAddons(modrinth(projects, state).source).forFriends({ dir, version: VERSION, kind: 'server-mod', mobs: false }))!
}
const modOf = (jar: Buffer): FriendMod => {
  const info = readJar(jar, 'server-mod')!
  return { id: info.ids[0]!, name: info.name, version: info.version, sha512: sha(jar) }
}

async function player(projects: Record<string, Project>, own: { catalog?: Buffer[]; folder?: Record<string, Buffer> } = {}, state?: { down?: boolean }) {
  const root = await mkdtemp(join(tmpdir(), 'mcwl-join-mods-')), gameDir = join(root, 'game'), { source, asked } = modrinth(projects, state)
  await mkdir(join(gameDir, 'mods'), { recursive: true })
  const catalog = await Promise.all((own.catalog ?? []).map(async (jar, i) => { const path = join(root, `catalog${i}.jar`); await writeFile(path, jar); return path }))
  for (const [name, jar] of Object.entries(own.folder ?? {})) await writeFile(join(gameDir, 'mods', name), jar)
  const files = new JoinModFiles(join(root, 'server-mods'), { enabledFiles: async () => catalog }, source, () => gameDir)
  const install = async (mods: FriendMod[]) => files.install((await files.compare(VERSION, mods)).add, () => undefined, new AbortController().signal)
  /** The ids of the mods in the list the game is started with. */
  const listed = async (mods: FriendMod[], extra: FriendMod[] = []) => {
    const ready = await files.prepare(VERSION, { key: 'k', mods }, extra)
    if (!ready) return null
    const paths = (await readFile(join(root, 'server-mods', 'join.txt'), 'utf8')).trim().split('\n').filter(Boolean)
    const names = await Promise.all(paths.map(async (path) => { const info = readJar(await readFile(path), 'server-mod')!; return `${info.ids[0]} ${info.version}` }))
    return { names: names.sort(), folder: ready.modsFolder }
  }
  return { root, gameDir, files, asked, install, listed }
}

describe('the list of mods the host makes for friends', () => {
  it('has the mods of the server with hashes and their place on Modrinth, though the client side is only optional there', async () => {
    const list = await hostList({ 'a.jar': api, 'm.jar': map, 'off.jar.disabled': modJar('off') }, PROJECTS)
    expect(list).toEqual([
      { id: 'fabric-api', name: 'Мод fabric-api', version: '2.0', sha512: sha(api), project: 'Api', versionId: 'Apiv1' },
      { id: 'xaerominimap', name: "Xaero's Minimap", version: '26.6', sha512: sha(map), project: 'Map', versionId: 'Mapv1' },
    ])
    expect(readFriendMods(writeFriendMods(list))).toEqual(list)
  })

  it('leaves out what works only on one side', async () => {
    const jars = { 's.jar': modJar('server-side', { environment: 'server' }), 'c.jar': modJar('client-side', { environment: 'client' }), 'u.jar': modJar('by-modrinth'), 'k.jar': modJar('kept') }
    expect((await hostList(jars, { U: { jar: jars['u.jar'], client: 'unsupported' } })).map((m) => m.id)).toEqual(['kept'])
  })

  it('takes what the others need, through several steps, even when Modrinth calls it server-only', async () => {
    const jars = {
      '1.jar': modJar('top', { depends: { middle: '*', minecraft: '*' } }), '2.jar': modJar('mid', { provides: ['middle'], depends: { base: '*' } }), '3.jar': modJar('base'), '4.jar': modJar('lonely'),
    }
    const list = await hostList(jars, { M: { jar: jars['2.jar'], client: 'unsupported' }, B: { jar: jars['3.jar'], client: 'unsupported' }, L: { jar: jars['4.jar'], client: 'unsupported' } })
    expect(list.map((m) => m.id).sort()).toEqual(['base', 'mid', 'top'])
  })

  it('names a JAR Modrinth does not know, and is made without Modrinth too', async () => {
    expect(await hostList({ 'own.jar': modJar('own-mod') }, {})).toMatchObject([{ id: 'own-mod', project: null, versionId: null }])
    expect((await hostList({ 'a.jar': api, 'm.jar': map }, PROJECTS, { down: true })).map((m) => m.id)).toEqual(['fabric-api', 'xaerominimap'])
  })

  it('is refused by the friend when it is not a list', () => {
    const one = modOf(api)
    for (const text of ['', '{}', '{"v":2,"mods":[]}', JSON.stringify({ v: 1, mods: [{ ...one, sha512: '../x' }] }), JSON.stringify({ v: 1, mods: [{ ...one, id: '../x' }] })]) expect(readFriendMods(text)).toBeNull()
    // Fields of a later launcher are not a reason to refuse.
    expect(readFriendMods(JSON.stringify({ v: 1, later: 1, mods: [{ ...one, later: 1 }] }))).toEqual([one])
  })
})

describe('the mods of a server in the game of a friend', () => {
  it('downloads what is missing and starts only this game with it', async () => {
    const p = await player(PROJECTS, { folder: { 'skin.jar': modJar('customskinloader') } }), mods = [modOf(api), modOf(map)]
    await p.install(mods)
    expect(await p.listed(mods)).toEqual({ names: ['fabric-api 2.0', 'xaerominimap 26.6'], folder: undefined })
    expect(await readdir(join(p.gameDir, 'mods'))).toEqual(['skin.jar'])
    // Any other server and a single player game.
    expect(await p.listed([])).toBeNull()
    // The second time nothing is downloaded, even without Modrinth.
    p.asked.length = 0
    await p.install(mods)
    expect(p.asked).toEqual([])
  })

  it('leaves alone what the player has in the same version', async () => {
    const p = await player(PROJECTS, { catalog: [api], folder: { 'map.jar': map } })
    expect(await p.files.compare(VERSION, [modOf(api), modOf(map)])).toEqual({ add: [], replaced: [], unknown: [] })
    expect(await p.listed([modOf(api), modOf(map)])).toBeNull()
  })

  it('puts the version of the server in place of another one, for this game only', async () => {
    const old = modJar('fabric-api', { version: '1.0' }), newer = modJar('needs-new', { depends: { 'fabric-api': '>=3' } }), fine = modJar('fine', { depends: { 'fabric-api': '>=1' } })
    const p = await player(PROJECTS, { catalog: [newer, fine], folder: { 'api.jar': old, 'mine.jar': modJar('mine') } })
    expect((await p.files.compare(VERSION, [modOf(api)])).replaced.sort()).toEqual(['Мод fabric-api', 'Мод needs-new'])
    await p.install([modOf(api)])
    const { names, folder } = (await p.listed([modOf(api)]))!
    expect(names).toEqual(['fabric-api 2.0', 'fine 1.0', 'mine 1.0'])
    // Fabric would read the old copy from `mods/`: it gets an empty folder instead.
    expect(await readdir(folder!)).toEqual([])
    expect((await readdir(join(p.gameDir, 'mods'))).sort()).toEqual(['api.jar', 'mine.jar'])
    expect(await readFile(join(p.gameDir, 'mods', 'api.jar'))).toEqual(old)
  })

  it('names an unknown JAR and never asks for it; the rest starts without what needs it', async () => {
    const own = modJar('castle'), addon = modJar('castle-addon', { depends: { castle: '*' } }), projects = { ...PROJECTS, Addon: { jar: addon } }
    const p = await player(projects), mods = [modOf(own), modOf(addon), modOf(api)]
    expect((await p.files.compare(VERSION, mods)).unknown.map((m) => m.id)).toEqual(['castle'])
    await expect(p.install(mods)).rejects.toMatchObject({ code: 'MOD_UNAVAILABLE' })
    const agreed = [modOf(addon), modOf(api)]
    await p.install(agreed)
    expect((await p.listed(agreed))?.names).toEqual(['fabric-api 2.0'])
    // The player has got the file from the friend.
    const q = await player(projects, { folder: { 'castle.jar': own } })
    expect((await q.files.compare(VERSION, mods)).unknown).toEqual([])
  })

  it('refuses a spoiled file, a file of another mod and a file spoiled later', async () => {
    const p = await player({ Api: { jar: api, broken: true } })
    await expect(p.install([modOf(api)])).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })
    expect(await readdir(join(p.root, 'server-mods'))).toEqual([])
    const q = await player(PROJECTS)
    await expect(q.install([{ ...modOf(map), id: 'something-else' }])).rejects.toMatchObject({ code: 'MOD_UNAVAILABLE' })
    await q.install([modOf(api)])
    await writeFile(join(q.root, 'server-mods', `${sha(api)}.jar`), 'spoiled')
    await expect(q.listed([modOf(api)])).rejects.toMatchObject({ code: 'MOD_UNAVAILABLE' })
  })

  it('understands the version ranges of Fabric', () => {
    for (const [version, range, ok] of [
      ['1.2.3', '*', true], ['1.2.3', '>=1.2', true], ['1.2', '>=1.2.1', false], ['0.150.1+26.4', '>=0.150.2', false], ['0.150.2+26.4', '>=0.150.2', true], ['1.3', '>=1.2 <1.3', false],
      ['1.2.9', '~1.2.3', true], ['1.2.9', '1.2.x', true], ['26.5-beta.1', '<26.5-', false], ['fabric-26.4', '>=9', true], ['1.0', 'something', true],
    ] as const) expect([version, range, fits(version, [range])]).toEqual([version, range, ok])
    expect(fits('2.0', ['1.x', '>=2'])).toBe(true)
  })

  it('fills only gaps with what the player has added for a server', () => {
    const own = [{ path: 'a', hash: '', inFolder: false, info: readJar(modJar('fabric-api', { version: '1.0' }), 'server-mod')! }] satisfies OwnMod[]
    expect(arrange(own, [], [modOf(api), modOf(map)])).toEqual({ add: [modOf(map)], leave: [] })
  })
})

/** The friend's launcher; the host answers with `list`, null — an older launcher. */
async function friend(list: FriendMod[] | null, projects: Record<string, Project> = PROJECTS, type = 'fabric', updateMods: FriendsDeps['updateMods'] = async () => undefined) {
  const state = { down: false }, p = await player(projects, {}, state), sent: NetCommand[] = [], played: { version: string; mods: JoinMods }[] = []
  let emit: (e: NetEvent) => void = () => undefined, stopped = () => undefined as void
  const deps = {
    store: { get: (key: string) => (key === 'friends.list' ? [{ code: 'ABCDEFGH', name: 'Сервер', version: VERSION, type, hostNickname: 'Host' }] : undefined), set: () => undefined },
    server: { onChange: () => () => undefined, state: () => ({ status: 'stopped' }), isActive: () => false },
    net: {
      onEvent: (cb: typeof emit) => { emit = cb; return () => undefined },
      send: async (cmd: NetCommand) => {
        sent.push(cmd)
        if (cmd.t === 'guest-connect') emit({ t: 'guest-connected', id: cmd.id, code: cmd.code, port: 5555, path: null })
        if (cmd.t === 'guest-mods') emit({ t: 'guest-mods', id: cmd.id, mods: list && writeFriendMods(list) })
      },
    },
    coordinator: { ticket: async () => ({ ticket: 't', nickname: 'Alex', verified: false }) }, serversDir: p.root, nickname: () => 'Alex', account: () => null, withAccountToken: () => null,
    play: async (_target: unknown, version: string, mods: JoinMods) => void played.push({ version, mods }), mods: p.files, updateMods,
    onGameStopped: (cb: () => void) => { stopped = cb; return () => undefined }, logger, record: () => undefined,
  } as unknown as FriendsDeps
  const friends = new FriendsService(deps)
  return { ...p, friends, sent, played, state, stop: () => stopped(), mods: () => friends.state().friends[0]!.mods }
}

describe('Play on the server of a friend', () => {
  it('gets the mods first and tells how it goes', async () => {
    const f = await friend([modOf(api), modOf(map)]), seen: string[] = []
    f.friends.onChange((s) => { const state = s.friends[0]!.mods?.state; if (state && seen.at(-1) !== state) seen.push(state) })
    await f.friends.playFriend('ABCDEFGH')
    expect(seen).toEqual(['checking', 'installing', 'ready'])
    expect(f.played).toEqual([{ version: VERSION, mods: { key: 'friend:ABCDEFGH', mods: [modOf(api), modOf(map)], updated: true } }])
    f.stop()
    expect(f.mods()).toBeUndefined()
  })

  it("updates the player's own mods before it compares them with the server", async () => {
    const seen: unknown[] = [], order: string[] = []
    const f = await friend([modOf(api)], PROJECTS, 'fabric', async (version, { progress }) => { order.push(`update ${version}`); progress(0.5) })
    const compare = vi.spyOn(f.files, 'compare')
    compare.mockImplementation(async (_version, mods) => { order.push('compare'); return { add: [...mods], replaced: [], unknown: [] } })
    f.friends.onChange((s) => { const { mods } = s.friends[0]!; if (mods?.state === 'installing' && mods.total === 1) seen.push(mods.done) })
    await f.friends.playFriend('ABCDEFGH')
    expect([order[0], order[1], seen]).toEqual([`update ${VERSION}`, 'compare', [0.5]])
    expect(f.played[0]?.mods.updated).toBe(true)
  })

  it.each([['an older launcher of the host', null, 'fabric'], ['a server without mods', [modOf(api)], 'vanilla']] as const)('joins as before: %s', async (_name, list, type) => {
    const f = await friend(list && [...list], PROJECTS, type)
    await f.friends.playFriend('ABCDEFGH')
    expect(f.played).toEqual([{ version: VERSION, mods: { key: 'friend:ABCDEFGH', mods: [], ...(type === 'fabric' ? { updated: true } : {}) } }])
    expect([f.mods(), f.asked, f.sent.some((cmd) => cmd.t === 'guest-mods')]).toEqual([undefined, [], type === 'fabric'])
  })

  it('leaves an unknown JAR to the player', async () => {
    const own = modJar('castle'), f = await friend([modOf(own), modOf(api)])
    await f.friends.playFriend('ABCDEFGH')
    expect([f.played, f.mods()]).toEqual([[], { state: 'unknown', mods: [{ id: 'castle', name: 'Мод castle' }] }])
    expect(existsSync(join(f.root, 'server-mods'))).toBe(false)
    // Agreed to something else than what is on the server now.
    await f.friends.playFriend('ABCDEFGH', ['other'])
    expect(f.played).toEqual([])
    await f.friends.playFriend('ABCDEFGH', ['castle'])
    expect(f.played[0]?.mods.mods.map((m) => m.id)).toEqual(['fabric-api'])
  })

  it('does not start after a failure, and the next try goes on', async () => {
    const f = await friend([modOf(api)])
    f.state.down = true
    await f.friends.playFriend('ABCDEFGH')
    expect([f.played, f.mods()]).toMatchObject([[], { state: 'failed', error: { code: 'SERVER_MODS_FAILED' } }])
    f.state.down = false
    await f.friends.playFriend('ABCDEFGH')
    expect(f.played).toHaveLength(1)
    const broken = await friend([modOf(api)], { Api: { jar: api, broken: true } })
    await broken.friends.playFriend('ABCDEFGH')
    expect([broken.played, broken.mods()]).toMatchObject([[], { state: 'failed', error: { code: 'CHECKSUM_MISMATCH' } }])
  })
})

const REFUSED = [
  '[INFO] net.minecraft.client.gui.screens.ConnectScreen: Connecting to play.example.com, 25565',
  '[ERROR] net.fabricmc.fabric.impl.client.registry.sync.ClientRegistrySyncHandler: Received unknown remote registry entries from server',
  '[ERROR] net.fabricmc.fabric.impl.client.registry.sync.ClientRegistrySyncHandler: Registry entry (xaerominimap:no_minimap) is missing from local registry (minecraft:mob_effect)',
  '[ERROR] net.fabricmc.fabric.impl.client.registry.sync.ClientRegistrySyncHandler: Registry entry (xaerominimap:no_waypoints) is missing from local registry (minecraft:mob_effect)',
  '[ERROR] net.fabricmc.fabric.impl.client.registry.sync.ClientRegistrySyncHandler: Registry remapping failed!',
  // The game speaks the language of the player.
  '[WARN] net.minecraft.client.multiplayer.ClientCommonPacketListenerImpl: Client disconnected with reason: Получено 8 записей реестра, неизвестных этому клиенту.Обычно это вызвано отличающимся списком модов клиента и сервера.',
]
/** The game has no Fabric API: the server says it all itself. */
const REFUSED_WITHOUT_API = [
  REFUSED[0]!,
  '[WARN] net.minecraft.client.multiplayer.ClientCommonPacketListenerImpl: Client disconnected with reason: This server requires Fabric API installed on your client!',
  'The following registry entry namespaces may be related:', '', 'xaerominimap', '', '', "Contact the server's administrator for more information!",
]

describe('a server that has refused the game without its mods', () => {
  async function refused(projects: Record<string, Project>, joined: ReturnType<ConstructorParameters<typeof MissingMods>[0]['joined']>, lines = REFUSED) {
    const p = await player(projects), data = new Map<string, unknown>()
    const missing = new MissingMods({ store: { get: <T>(k: string) => data.get(k) as T, set: (k, v) => void data.set(k, v) }, files: p.files, joined: () => joined, logger })
    for (const line of lines) missing.gameLine(line)
    await vi.waitFor(() => expect(missing.state()?.status).toBe('ready'))
    return { missing, p }
  }
  const NOWHERE = { target: undefined, mods: undefined, version: VERSION }

  it('offers the mod that is certain, installs it with its needs, and keeps it for this server alone', async () => {
    const { missing, p } = await refused(PROJECTS, NOWHERE)
    expect(missing.state()).toEqual({ mods: [{ id: 'xaerominimap', title: "Xaero's Minimap" }], status: 'ready' })
    await missing.install()
    expect(missing.state()?.status).toBe('installed')
    const mods = missing.modsFor('play.example.com', VERSION)
    expect(mods.map((m) => m.id).sort()).toEqual(['fabric-api', 'xaerominimap'])
    expect((await p.listed([], mods))?.names).toEqual(['fabric-api 2.0', 'xaerominimap 26.6'])
    expect([missing.modsFor('other.example.com', VERSION), missing.modsFor('play.example.com', '26.4')]).toEqual([[], []])
    missing.dismiss()
    expect(missing.state()).toBeNull()
  })

  it('understands a server that misses Fabric API in the game', async () => {
    const { missing } = await refused(PROJECTS, NOWHERE, REFUSED_WITHOUT_API)
    expect(missing.state()?.mods).toEqual([{ id: 'fabric-api', title: 'Fabric API' }, { id: 'xaerominimap', title: "Xaero's Minimap" }])
    await missing.install()
    expect(missing.modsFor('play.example.com', VERSION).map((m) => m.id).sort()).toEqual(['fabric-api', 'xaerominimap'])
  })

  it('says nothing about other refusals', async () => {
    const p = await player(PROJECTS), missing = new MissingMods({ store: { get: () => undefined, set: () => undefined }, files: p.files, joined: () => NOWHERE, logger })
    for (const line of [REFUSED[0]!, 'xaerominimap', '[WARN] X: Client disconnected with reason: You are banned', REFUSED[2]!]) missing.gameLine(line)
    expect(missing.state()).toBeNull()
  })

  it('knows a friend by the code, whatever the port is', async () => {
    const target = { host: '127.0.0.1', port: 63527 }, lines = ['Connecting to 127.0.0.1, 63527', ...REFUSED.slice(1)]
    const { missing } = await refused(PROJECTS, { target, mods: { key: 'friend:ABCDEFGH', mods: [] }, version: VERSION }, lines)
    await missing.install()
    expect(missing.modsFor('friend:ABCDEFGH', VERSION)).toHaveLength(2)
    // A server on this computer the launcher knows nothing about.
    const other = await refused(PROJECTS, NOWHERE, lines)
    await expect(other.missing.install()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it.each([
    ['another id inside', { Map: { jar: modJar('xaero-other'), title: "Xaero's Minimap" } }],
    ['two projects with this id', { ...PROJECTS, Copy: { jar: modJar('xaerominimap', { version: '9' }), title: 'Xaero Minimap' } }],
    ['nothing alike', {}],
  ] as [string, Record<string, Project>][])('only names the mod when there is no certain match: %s', async (_name, projects) => {
    const { missing } = await refused(projects, NOWHERE)
    expect(missing.state()).toEqual({ mods: [{ id: 'xaerominimap', title: null }], status: 'ready' })
  })
})
