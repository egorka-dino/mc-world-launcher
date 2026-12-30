import { describe, expect, it, vi } from 'vitest'
import { SCHEME, createDeepLinkHandler, parseDeepLink } from '../../src/main/deepLink'

describe('parseDeepLink', () => {
  it.each(['0', '-9223372036854775808', '9223372036854775807', '-4214222208109204676'])('keeps the exact signed seed %s', (seed) => {
    expect(parseDeepLink(`mcworld-launcher://seed-world?seed=${seed}&version=26.3`)).toEqual({
      action: 'seed-world', world: { seed, version: '26.3' },
    })
  })

  it.each(['9223372036854775808', '-9223372036854775809', '1e10', 'foo', '01', '-0', '%2B1', '1&seed=2', '1&gameDir=%2Ftmp'])('shows an invalid-link state for %s', (seed) => {
    expect(parseDeepLink(`mcworld-launcher://seed-world?seed=${seed}&version=26.3`)).toEqual({ action: 'seed-world', world: null })
  })

  it('maps any mcworld-launcher URL to open, ignoring host, path and query', () => {
    for (const raw of ['mcworld-launcher://open', 'mcworld-launcher:open', 'mcworld-launcher://x/y?z=1#f', 'MCWORLD-LAUNCHER://play?version=26.3&server=evil']) {
      expect(parseDeepLink(raw), raw).toEqual({ action: 'open' })
    }
    expect(SCHEME).toBe('mcworld-launcher')
  })

  it('rejects other schemes, javascript:, empty and garbage', () => {
    for (const raw of ['', 'https://mc-world.egorka.fun', 'mcworld://open', 'javascript:alert(1)', 'file:///etc/passwd', 'not a url', 'mcworld-launcher']) {
      expect(parseDeepLink(raw), raw).toBeNull()
    }
  })

  it('rejects input over 2,048 characters and non-strings', () => {
    expect(parseDeepLink(`mcworld-launcher://open?${'a'.repeat(10_000)}`)).toBeNull()
    expect(parseDeepLink(`mcworld-launcher://${'a'.repeat(2048 - 'mcworld-launcher://'.length)}`)).toEqual({ action: 'open' })
    expect(parseDeepLink(`mcworld-launcher://${'a'.repeat(2049 - 'mcworld-launcher://'.length)}`)).toBeNull()
    expect(parseDeepLink(undefined as unknown as string)).toBeNull()
  })
})

describe('links to servers', () => {
  it.each([
    ['friends/join?code=ABCDEFGH&play=1', { kind: 'friend', code: 'ABCDEFGH' }],
    ['play/world?id=1xY5LNIIVCy4zxt7', { kind: 'world', id: '1xY5LNIIVCy4zxt7' }],
    ['play/server?address=play.example.com%3A25570', { kind: 'external', address: 'play.example.com:25570' }],
    ['play/server?address=Play.Example.com:25565', { kind: 'external', address: 'play.example.com' }],
  ])('%s joins', (link, expected) => {
    expect(parseDeepLink(`mcworld-launcher://${link}`)).toEqual({ action: 'join', link: expected })
  })

  it.each([
    'friends/join?code=nope&play=1', 'friends/join?code=ABCDEFGH&play=2', 'friends/join?code=ABCDEFGH&play=1&token=x', 'play/world?id=', 'play/world?id=..%2Fx', 'play/world?name=x',
    'play/server?address=127.0.0.1:25570', 'play/server?address=2130706433', 'play/server?address=localhost', 'play/server?address=-x.example', 'play/server?address=a.example%20--demo',
    'play/server?address=a.example&version=1.8.9', 'play/server?address=a.example&address=b.example', 'play/server?address=a.example:99999',
  ])('%s cannot be used, and nothing of it is kept', (link) => {
    expect(parseDeepLink(`mcworld-launcher://${link}`)).toEqual({ action: 'join', link: null })
  })

  it('the old invitation still only adds the server', () => {
    expect(parseDeepLink('mcworld-launcher://friends/join?code=ABCD-EFGH')).toEqual({ action: 'friends', code: 'ABCDEFGH' })
    expect(parseDeepLink('mcworld-launcher://friends')).toEqual({ action: 'friends', code: null })
  })

  it('a cold start keeps the link through a repeated event and gives it out once', () => {
    let ready = false
    const join = vi.fn(), friends = vi.fn(), log = vi.fn()
    const h = createDeepLinkHandler({ ready: () => ready, reveal: vi.fn(), log, join, friends })
    h.onUrl('mcworld-launcher://play/world?id=abc')
    h.onUrl('mcworld-launcher://play/world?id=abc')
    h.onUrl('mcworld-launcher://open')
    ready = true
    h.onReady()
    h.onReady()
    expect(join).toHaveBeenCalledExactlyOnceWith({ kind: 'world', id: 'abc' })
    expect(friends).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledExactlyOnceWith('join')
  })
})

describe('createDeepLinkHandler', () => {
  function make(ready: boolean) {
    const state = { ready }
    const reveal = vi.fn()
    const log = vi.fn()
    const showSeedWorld = vi.fn()
    return { state, reveal, log, showSeedWorld, h: createDeepLinkHandler({ ready: () => state.ready, reveal, log, showSeedWorld }) }
  }

  it('reveals the window and logs only the action when the app is ready', () => {
    const { h, reveal, log } = make(true)
    h.onUrl('mcworld-launcher://open?secret=token')
    expect(reveal).toHaveBeenCalledOnce()
    expect(log).toHaveBeenCalledExactlyOnceWith('open')
  })

  it('ignores invalid links', () => {
    const { h, reveal, log } = make(true)
    h.onUrl('https://example.com')
    expect(reveal).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('remembers a link that arrives before ready and handles it once when the window opens', () => {
    const { h, state, reveal, log } = make(false)
    h.onUrl('mcworld-launcher://open')
    h.onUrl('mcworld-launcher://open')
    expect(reveal).not.toHaveBeenCalled()
    state.ready = true
    h.onReady()
    h.onReady()
    expect(reveal).toHaveBeenCalledOnce()
    expect(log).toHaveBeenCalledOnce()
  })

  it('does nothing on ready when no link arrived', () => {
    const { h, reveal } = make(true)
    h.onReady()
    expect(reveal).not.toHaveBeenCalled()
  })

  it('displays the seed once after a cold start and keeps it when a generic link follows', () => {
    const { h, state, showSeedWorld, log } = make(false)
    h.onUrl('mcworld-launcher://seed-world?seed=-9223372036854775808&version=26.3')
    h.onUrl('mcworld-launcher://open')
    expect(showSeedWorld).not.toHaveBeenCalled()
    state.ready = true
    h.onReady()
    h.onReady()
    expect(showSeedWorld).toHaveBeenCalledExactlyOnceWith({ world: { seed: '-9223372036854775808', version: '26.3' } })
    expect(log).toHaveBeenCalledExactlyOnceWith('seed-world')
  })
})
