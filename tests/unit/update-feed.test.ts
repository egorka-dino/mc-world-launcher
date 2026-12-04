import { describe, expect, it, vi } from 'vitest'
import { FeedError, fetchFeed, isNewer, parseFeed, stripQuery } from '../../src/main/update/feed'

const BASE = 'https://github.com/o/r/releases/latest/download'
const yml = (over = '') => `version: 0.2.1
files:
  - url: MC-World-Launcher-mac-universal.zip
    sha512: abc==
    size: 123456
  - url: MC-World-Launcher-mac-universal.dmg
    sha512: def==
    size: 654321
path: MC-World-Launcher-mac-universal.zip
sha512: abc==
releaseDate: '2026-12-04T10:00:00.000Z'
${over}`

describe('parseFeed', () => {
  it('reads version, files and release date; resolves file names against the feed', () => {
    const f = parseFeed(yml(), BASE)
    expect(f.version).toBe('0.2.1')
    expect(f.releaseDate).toBe('2026-12-04T10:00:00.000Z')
    expect(f.files[0]).toEqual({ url: `${BASE}/MC-World-Launcher-mac-universal.zip`, sha512: 'abc==', size: 123456 })
  })

  it.each([
    ['not yaml', ': : :\n\t- ['],
    ['empty', ''],
    ['no files', 'version: 1.0.0\nfiles: []\nreleaseDate: x'],
    ['no sha512', 'version: 1.0.0\nfiles:\n  - url: a.zip\n    size: 1\nreleaseDate: x'],
    ['no release date', 'version: 1.0.0\nfiles:\n  - url: a.zip\n    sha512: x\n    size: 1'],
    ['bad version', 'version: not-a-version\nfiles:\n  - url: a.zip\n    sha512: x\n    size: 1\nreleaseDate: x'],
    ['size as text', 'version: 1.0.0\nfiles:\n  - url: a.zip\n    sha512: x\n    size: big\nreleaseDate: x'],
    ['another host', `version: 1.0.0\nfiles:\n  - url: https://evil.example/a.zip\n    sha512: x\n    size: 1\nreleaseDate: x`],
    ['downgrade to http', `version: 1.0.0\nfiles:\n  - url: http://github.com/a.zip\n    sha512: x\n    size: 1\nreleaseDate: x`],
  ])('rejects %s', (_n, text) => {
    expect(() => parseFeed(text, BASE)).toThrow(FeedError)
  })
})

describe('isNewer', () => {
  it.each([
    ['0.2.1', '0.2.0', true],
    ['0.10.0', '0.9.9', true],
    ['0.2.0', '0.2.0', false],
    ['0.1.9', '0.2.0', false],
    ['0.3.0-beta.1', '0.2.0', false],
    ['garbage', '0.2.0', false],
  ])('%s vs %s → %s', (remote, current, expected) => expect(isNewer(remote, current)).toBe(expected))
})

describe('fetchFeed', () => {
  const reply = (status: number, body = '') => vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch
  it('requests latest-mac.yml and parses it', async () => {
    const f = reply(200, yml())
    expect((await fetchFeed(`${BASE}/`, f)).version).toBe('0.2.1')
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(`${BASE}/latest-mac.yml`)
  })
  it('fails on HTTP errors and network failures', async () => {
    await expect(fetchFeed(BASE, reply(404))).rejects.toThrow(FeedError)
    await expect(fetchFeed(BASE, (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch)).rejects.toThrow('fetch failed')
  })
  it('fails on malformed yml', async () => {
    await expect(fetchFeed(BASE, reply(200, 'version: 1'))).rejects.toThrow(FeedError)
  })
})

describe('stripQuery', () => {
  it('drops query string and fragment', () => {
    expect(stripQuery('https://h.example/a/b.zip?token=SECRET#x')).toBe('https://h.example/a/b.zip')
    expect(stripQuery('nope')).toBe('<invalid url>')
  })
})
