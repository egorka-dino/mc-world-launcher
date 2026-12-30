import { describe, expect, it, vi } from 'vitest'
import worker from '../../coordinator/src/index'
import { JoinLinks } from '../../src/core/services/JoinLinks'
import type { JoinLinksDeps } from '../../src/core/services/JoinLinks'
import { LauncherError } from '../../src/shared/errors'
import { SHARE_ORIGIN, shareLink } from '@shared/friends'
import { externalJoin, friendJoin, joinLauncherUrl, joinPageUrl, readJoinPage, readJoinUrl, worldJoin } from '../../src/shared/joinLinks'
import type { JoinLink } from '../../src/shared/joinLinks'
import type { GameState } from '../../src/shared/lifecycle'
import { normalizeInviteCode } from '../../src/shared/p2pProtocol'
import { EMPTY_SERVER_LIST_STATE } from '../../src/shared/servers'

const ORIGIN = 'https://coordinator.example'
const LINKS: JoinLink[] = [{ kind: 'friend', code: 'ABCDEFGH' }, { kind: 'world', id: '1xY5LNIIVCy4zxt7' }, { kind: 'external', address: 'play.example.com:25570' }]

describe('the two addresses of the coordinator', () => {
  const origins = [SHARE_ORIGIN, 'https://mcwl-coordinator.mcworld.workers.dev']

  it('new invitations use the custom domain', () => {
    expect(shareLink('ABCDEFGH')).toBe('https://join.mcworld.egorka.fun/j/ABCDEFGH')
  })

  it.each(origins)('%s: invitations and join pages are read', (origin) => {
    expect(normalizeInviteCode(shareLink('ABCDEFGH', origin))).toBe('ABCDEFGH')
    for (const link of LINKS) expect(readJoinPage(new URL(joinPageUrl(link, origin)))).toEqual(link)
  })
})

describe('the address of a join link', () => {
  it.each(LINKS)('$kind comes back the same from the page and from the launcher link', (link) => {
    expect(readJoinPage(new URL(joinPageUrl(link, ORIGIN)))).toEqual(link)
    expect(readJoinUrl(new URL(joinLauncherUrl(link)))).toEqual(link)
  })

  it('a link to a friend is an invitation for everything older', () => {
    const url = joinPageUrl(LINKS[0]!, ORIGIN)
    expect(normalizeInviteCode(url)).toBe('ABCDEFGH')
    expect(readJoinPage(new URL(`${ORIGIN}/j/ABCDEFGH`))).toBeNull()
    expect(readJoinUrl(new URL('mcworld-launcher://friends/join?code=ABCDEFGH'))).toBeUndefined()
  })

  it('there is no link to this computer or to something that is not a server', () => {
    for (const address of ['localhost', '127.0.0.1:25570', '127.1', '0x7f000001', 'a.localhost', '0.0.0.0', 'a b', 'a/b', '', '-x']) expect(externalJoin(address), address).toBeNull()
    expect(externalJoin('Сервер.рф')).toEqual({ kind: 'external', address: 'xn--b1afb6bcb.xn--p1ai' })
    expect(externalJoin('Geyser_craft.exaroton.me')).toEqual({ kind: 'external', address: 'geyser_craft.exaroton.me' })
    expect(worldJoin('a/b')).toBeNull()
    expect(friendJoin('ABCD')).toBeNull()
  })
})

describe('the pages of the coordinator', () => {
  const get = (path: string) => worker.fetch(new Request(`${ORIGIN}${path}`), {} as never)

  it.each(LINKS)('$kind: opens the launcher by itself and by the button', async (link) => {
    const response = await get(joinPageUrl(link, ''))
    const html = await response.text(), nonce = /<script nonce="([^"]+)">/.exec(html)?.[1]
    expect(response.status).toBe(200)
    expect(html).toContain(`href="${joinLauncherUrl(link).replaceAll('&', '&#38;')}"`)
    expect(nonce).toBeTruthy()
    expect(response.headers.get('content-security-policy')).toContain(`script-src 'nonce-${nonce}'`)
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect((await (await get(joinPageUrl(link, ''))).text())).not.toContain(nonce)
  })

  it('the old invitation has no script and still adds the server', async () => {
    const response = await get('/j/abcd-efgh'), html = await response.text()
    expect(html).toContain('href="mcworld-launcher://friends/join?code=ABCDEFGH"')
    expect(html).toContain('ABCD-EFGH')
    expect(html).not.toContain('<script')
    expect(response.headers.get('content-security-policy')).not.toContain('script-src')
  })

  it.each(['/play/server/127.0.0.1', '/play/server/a%22%3E%3Cb', '/play/server/%E0%A4%A', '/play/world/a.b', '/play/other/x', '/play/server/a.example/x', '/j/nope?play=1', '/play'])('%s is not found', async (path) => {
    expect((await get(path)).status).toBe(404)
  })
})

function make(over: { game?: GameState; own?: boolean; worlds?: string[]; later?: string[]; external?: string[] } = {}) {
  const calls: string[] = []
  const state = { game: over.game ?? ({ kind: 'idle', install: 'installed' } as GameState), worlds: over.worlds ?? ['w1'], external: over.external ?? [], failed: false, loading: false, gettingReady: false, waking: false }
  const did = (name: string) => vi.fn(async (arg?: string) => { calls.push(arg === undefined ? name : `${name} ${arg}`) })
  const servers = () => ({
    ...EMPTY_SERVER_LIST_STATE, failed: state.failed, ...(state.waking ? { join: { kind: 'waking' as const, id: 'w1', startedAt: 1 } } : {}),
    servers: state.worlds.map((id) => ({ id, name: id, address: `${id}.example`, port: null, version: null, status: 'offline' as const, players: null })),
  })
  const d = {
    game: { state: () => state.game, playOnServer: did('world') },
    servers: { state: servers, refresh: vi.fn(async () => { calls.push('refresh'); state.worlds = [...state.worlds, ...(over.later ?? [])]; return servers() }) },
    friends: {
      state: () => ({ servers: over.own ? [{ id: 'srv', code: 'ABCDEFGH' }] : [], friends: [] }), get gettingReady() { return state.gettingReady },
      addFriend: did('add friend'), playFriend: did('friend'), playOwn: did('own'),
    },
    external: {
      state: () => ({ servers: state.external.map((address) => ({ address, joining: false })), loading: state.loading, failed: false }),
      sync: vi.fn(async () => { calls.push('sync'); state.loading = false }), add: did('add'), play: did('external'),
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  }
  return { joins: new JoinLinks(d as unknown as JoinLinksDeps), calls, state, d }
}
const [FRIEND, WORLD, EXTERNAL] = [LINKS[0]!, { kind: 'world', id: 'w1' } as const, LINKS[2]!]

describe('JoinLinks', () => {
  it("a friend's server is added and played; the own one is started here", async () => {
    const theirs = make(), own = make({ own: true })
    await theirs.joins.play(FRIEND)
    await own.joins.play(FRIEND)
    expect(theirs.calls).toEqual(['add friend ABCDEFGH', 'friend ABCDEFGH'])
    expect(own.calls).toEqual(['own srv'])
  })

  it('a server of MC World goes the usual way; an unknown one is looked for once more', async () => {
    const known = make(), late = make({ worlds: [], later: ['w1'] }), gone = make({ worlds: [] }), offline = make({ worlds: [] })
    offline.state.failed = true
    await known.joins.play(WORLD)
    await late.joins.play(WORLD)
    expect(known.calls).toEqual(['world w1'])
    expect(late.calls).toEqual(['refresh', 'world w1'])
    await expect(gone.joins.play(WORLD)).rejects.toMatchObject({ code: 'JOIN_LINK_INVALID' })
    await expect(offline.joins.play(WORLD)).rejects.toMatchObject({ code: 'FRIENDS_OFFLINE' })
    expect(gone.d.game.playOnServer).not.toHaveBeenCalled()
  })

  it('another server is added once and played', async () => {
    const fresh = make(), known = make({ external: ['play.example.com:25570'] })
    fresh.state.loading = true
    await fresh.joins.play(EXTERNAL)
    await known.joins.play(EXTERNAL)
    expect(fresh.calls).toEqual(['sync', 'add play.example.com:25570', 'external play.example.com:25570'])
    expect(known.calls).toEqual(['external play.example.com:25570'])
  })

  it('the address of a server of MC World wakes that server', async () => {
    const listed = make(), late = make({ worlds: [], later: ['w1'] })
    late.d.external.add.mockRejectedValue(new LauncherError('SERVER_EXISTS'))
    for (const { joins } of [listed, late]) await joins.play({ kind: 'external', address: 'w1.example' })
    expect(listed.calls).toEqual(['world w1'])
    expect(late.calls).toEqual(['refresh', 'world w1'])
  })

  it('the same link again changes nothing; another one is refused before anything is added', async () => {
    const { joins, calls, state, d } = make()
    let finish!: () => void
    d.game.playOnServer.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    const first = joins.play(WORLD)
    await joins.play(WORLD)
    await expect(joins.play(FRIEND)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    finish()
    await first
    state.game = { kind: 'running', pid: 1, startedAt: 1 }
    await joins.play(WORLD)
    await expect(joins.play(EXTERNAL)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    expect(d.game.playOnServer).toHaveBeenCalledOnce()
    expect(calls).toEqual([])
    state.game = { kind: 'idle', install: 'installed' }
    await joins.play(FRIEND)
    expect(calls).toEqual(['add friend ABCDEFGH', 'friend ABCDEFGH'])
  })

  it.each([['gettingReady'], ['waking']] as const)('waits for no one: %s started by hand is busy too', async (key) => {
    const { joins, state, calls } = make()
    state[key] = true
    await expect(joins.play(EXTERNAL)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    expect(calls).toEqual([])
  })

  it('a failed join can be tried again', async () => {
    const { joins, calls, d } = make()
    d.friends.playFriend.mockRejectedValueOnce(new LauncherError('HOST_OFFLINE'))
    await expect(joins.play(FRIEND)).rejects.toMatchObject({ code: 'HOST_OFFLINE' })
    await joins.play(FRIEND)
    expect(calls.at(-1)).toBe('friend ABCDEFGH')
  })
})
