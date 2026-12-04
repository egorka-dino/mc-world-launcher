import { describe, expect, it, vi } from 'vitest'
import { SCHEME, createDeepLinkHandler, parseDeepLink } from '../../src/main/deepLink'

describe('parseDeepLink', () => {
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

describe('createDeepLinkHandler', () => {
  function make(ready: boolean) {
    const state = { ready }
    const reveal = vi.fn()
    const log = vi.fn()
    return { state, reveal, log, h: createDeepLinkHandler({ ready: () => state.ready, reveal, log }) }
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
})
