import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkAgainstFeed, fetchSignedManifest, verifyManifest, ManifestError } from '../../src/main/update/manifest'
import { readLimited, safeFetch } from '../../src/main/update/net'
import { UPDATE_PUBLIC_KEY, UPDATE_PUBLIC_KEYS } from '../../src/shared/updateKey'
import { buildManifest, signText, verifyText } from '../../scripts/sign-update-manifest.mjs'

const pair = () => {
  const k = generateKeyPairSync('ed25519')
  return { priv: k.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), pub: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), pubPem: k.publicKey.export({ type: 'spki', format: 'pem' }).toString() }
}
const text = `${JSON.stringify({ schema: 1, product: 'mc-world-launcher', version: '0.2.1', file: 'a.zip', size: 5, sha512: 'x' })}\n`

describe('the embedded public key', () => {
  it('is the key in build/update-public-key.pem (what the release script verifies against)', () => {
    const pem = readFileSync(resolve('build/update-public-key.pem'), 'utf8')
    expect(pem.replace(/-----[A-Z ]+-----|\s/g, '')).toBe(UPDATE_PUBLIC_KEY)
    expect(UPDATE_PUBLIC_KEYS[0]).toBe(UPDATE_PUBLIC_KEY)
  })
})

describe('verifyManifest', () => {
  const k = pair()
  it('accepts a manifest signed with the matching key', () => {
    expect(verifyManifest(Buffer.from(text), signText(text, k.priv), k.pub)).toMatchObject({ version: '0.2.1', file: 'a.zip', size: 5 })
  })
  it.each([
    ['another key', () => signText(text, pair().priv)],
    ['a different text', () => signText(text.replace('0.2.1', '0.2.2'), k.priv)],
    ['garbage', () => 'AAAA'],
    ['empty', () => ''],
  ])('rejects a signature from %s', (_n, sig) => {
    expect(() => verifyManifest(Buffer.from(text), sig(), k.pub)).toThrow(ManifestError)
  })
  it('during a rotation either of the accepted keys verifies', () => {
    const next = pair()
    expect(verifyManifest(Buffer.from(text), signText(text, next.priv), [k.pub, next.pub]).version).toBe('0.2.1')
    expect(verifyManifest(Buffer.from(text), signText(text, k.priv), [k.pub, next.pub]).version).toBe('0.2.1')
    expect(() => verifyManifest(Buffer.from(text), signText(text, pair().priv), [k.pub, next.pub])).toThrow(ManifestError)
  })
  it('rejects a bad public key and a signed manifest with unexpected content', () => {
    expect(() => verifyManifest(Buffer.from(text), signText(text, k.priv), 'not a key')).toThrow(ManifestError)
    const odd = '{"schema":2}\n'
    expect(() => verifyManifest(Buffer.from(odd), signText(odd, k.priv), k.pub)).toThrow('unexpected shape')
  })
})

describe('checkAgainstFeed', () => {
  const feed = { version: '0.2.1', releaseDate: 'x', files: [] }
  const file = { url: 'https://h.test/d/a.zip', sha512: 'x', size: 5 }
  const m = { schema: 1 as const, product: 'mc-world-launcher' as const, version: '0.2.1', file: 'a.zip', size: 5, sha512: 'x' }
  it('passes when everything agrees', () => expect(() => checkAgainstFeed(m, feed, file)).not.toThrow())
  it.each([
    ['version', { version: '0.2.2' }],
    ['file name', { file: 'b.zip' }],
    ['size', { size: 6 }],
    ['hash', { sha512: 'y' }],
  ])('rejects a different %s', (_n, over) => expect(() => checkAgainstFeed({ ...m, ...over }, feed, file)).toThrow(ManifestError))
})

describe('fetchSignedManifest', () => {
  const k = pair()
  const feed = { version: '0.2.1', releaseDate: 'x', files: [] }
  const file = { url: 'https://h.test/d/a.zip', sha512: 'x', size: 5 }
  const serve = (over: Record<string, Response | (() => Response)>) =>
    (async (url: string) => {
      const name = url.split('/').pop()!
      const r = over[name]
      return typeof r === 'function' ? r() : (r ?? new Response('', { status: 404 }))
    }) as unknown as typeof fetch
  it('fetches both files, verifies and cross-checks them', async () => {
    const f = serve({ 'update-manifest.json': new Response(text), 'update-manifest.json.sig': new Response(signText(text, k.priv)) })
    // a Response body can be read once: build fresh ones per call
    const fresh = (async (url: string) => new Response(url.endsWith('.sig') ? signText(text, k.priv) : text)) as unknown as typeof fetch
    void f
    expect((await fetchSignedManifest('https://h.test/d', feed, file, { fetch: fresh, publicKey: k.pub })).version).toBe('0.2.1')
  })
  it('a missing signature file is a refusal', async () => {
    const f = (async (url: string) => (url.endsWith('.sig') ? new Response('', { status: 404 }) : new Response(text))) as unknown as typeof fetch
    await expect(fetchSignedManifest('https://h.test/d', feed, file, { fetch: f, publicKey: k.pub })).rejects.toThrow('404')
  })
  it('an oversized manifest is refused while reading', async () => {
    const f = (async () => new Response('x'.repeat(20_000))) as unknown as typeof fetch
    await expect(fetchSignedManifest('https://h.test/d', feed, file, { fetch: f, publicKey: k.pub })).rejects.toThrow('too large')
  })
})

describe('safeFetch / readLimited', () => {
  const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } })
  it('follows redirects on the same host and to GitHub hosts', async () => {
    const calls: string[] = []
    const f = (async (url: string) => {
      calls.push(url)
      if (url === 'https://github.com/a') return redirect('https://release-assets.githubusercontent.com/b')
      return new Response('ok')
    }) as unknown as typeof fetch
    expect(await (await safeFetch('https://github.com/a', {}, f)).text()).toBe('ok')
    expect(calls).toEqual(['https://github.com/a', 'https://release-assets.githubusercontent.com/b'])
  })
  it.each([
    ['another host', 'https://evil.example/x'],
    ['plain http', 'http://github.com/x'],
    ['a look-alike host', 'https://githubusercontent.com.evil.example/x'],
  ])('refuses a redirect to %s', async (_n, to) => {
    const f = (async () => redirect(to)) as unknown as typeof fetch
    await expect(safeFetch('https://github.com/a', {}, f)).rejects.toThrow(/redirect/)
  })
  it('stops redirect loops', async () => {
    const f = (async () => redirect('https://github.com/a')) as unknown as typeof fetch
    await expect(safeFetch('https://github.com/a', {}, f)).rejects.toThrow('too many')
  })
  it('readLimited fails on the stream, not only on the header', async () => {
    await expect(readLimited(new Response('x'.repeat(100)), 50)).rejects.toThrow('too large')
    expect((await readLimited(new Response('x'.repeat(50)), 50)).length).toBe(50)
  })
})

describe('scripts/sign-update-manifest.mjs', () => {
  const k = pair()
  const run = (dir: string, env: Record<string, string>, extra: string[] = []) =>
    execFileSync('node', [resolve('scripts/sign-update-manifest.mjs'), dir, '0.2.1', '--public-key', join(dir, 'pub.pem'), ...extra], { env: { ...process.env, ...env }, stdio: 'pipe' })
  it('writes manifest and signature; they verify, and a manifest of another key fails in the script', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcwl-sign-'))
    writeFileSync(join(dir, 'MC-World-Launcher-mac-universal.zip'), 'zip bytes')
    writeFileSync(join(dir, 'pub.pem'), k.pubPem)
    run(dir, { MCWL_UPDATE_SIGNING_KEY: k.priv })
    const manifest = readFileSync(join(dir, 'update-manifest.json'), 'utf8')
    expect(manifest).toBe(buildManifest(join(dir, 'MC-World-Launcher-mac-universal.zip'), '0.2.1'))
    expect(verifyText(manifest, readFileSync(join(dir, 'update-manifest.json.sig'), 'utf8').trim(), k.pubPem)).toBe(true)
    expect(verifyManifest(Buffer.from(manifest), readFileSync(join(dir, 'update-manifest.json.sig'), 'utf8'), k.pub).size).toBe(9)
    expect(() => run(dir, { MCWL_UPDATE_SIGNING_KEY: pair().priv })).toThrow()
    expect(() => run(dir, { MCWL_UPDATE_SIGNING_KEY: '' })).toThrow()
  })
})
