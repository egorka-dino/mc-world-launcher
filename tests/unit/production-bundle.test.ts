import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * What a release contains. By default the test builds a normal production bundle into a scratch folder with EVERY e2e
 * variable set (so a leak through the environment would show up) and inspects the JavaScript. CI also points it at the
 * `out/` folder it is about to package and at the `out/` extracted from the packaged app.asar:
 *   MCWL_BUNDLE_OUT=<folder containing main/, preload/, renderer/> pnpm exec vitest run tests/unit/production-bundle.test.ts
 */
const external = process.env['MCWL_BUNDLE_OUT']
let scratch: string | undefined
let out = external ? resolve(external) : ''

const jsFiles = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(c|m)?js$/.test(e.name)).map((e) => join(e.parentPath, e.name)) : []

const E2E_ENV = {
  MCWL_UPDATE_FEED_URL: 'http://127.0.0.1:1/feed',
  MCWL_SERVERS_URL: 'http://127.0.0.1:1/servers',
  MCWL_SITE_ORIGIN: 'http://127.0.0.1:2',
  MCWL_E2E_OPEN_VIA: 'http://127.0.0.1:3/__mock/open',
  MCWL_E2E_RELEASES_VIA: 'http://127.0.0.1:4/__mock/release',
  MCWL_E2E_USER_DATA: '/tmp/mcwl-e2e',
  MCWL_E2E_DEBUG_PORT: '9229',
  MCWL_E2E_AUTO_APPLY: '1',
  MCWL_E2E_QUIT_AFTER_CHECK: '1',
  MCWL_E2E_SHOTS: '/tmp/mcwl-shots',
  MCWL_E2E_UISHOTS: '/tmp/mcwl-uishots',
  MCWL_E2E_UPDATE_PUBLIC_KEY: 'test-key',
  MCWL_FAKE_ERROR: 'UNKNOWN',
}

describe('production bundle', () => {
  beforeAll(() => {
    if (external) return
    scratch = mkdtempSync(join(tmpdir(), 'mcwl-prod-'))
    out = join(scratch, 'out')
    const require = createRequire(import.meta.url)
    const cli = join(require.resolve('electron-vite/package.json'), '..', 'bin', 'electron-vite.js')
    execFileSync(process.execPath, [cli, 'build', '--outDir', out], { stdio: 'pipe', env: { ...process.env, ...E2E_ENV } })
  }, 240_000)
  afterAll(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  })

  it('main contains no dev-only hooks, no developer offline switch and no e2e overrides', () => {
    const files = jsFiles(join(out, 'main'))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      expect(text, f).not.toContain('MCWL_FAKE_ERROR')
      expect(text, f).not.toMatch(/dev-offline|MCWL_DEV_OFFLINE/)
      // The feed override and the update-test hooks exist only in `--mode e2e` builds.
      expect(text, f).not.toMatch(/MCWL_UPDATE_FEED_URL|MCWL_SERVERS_URL|MCWL_SITE_ORIGIN|MCWL_E2E_|__MCWL_E2E__/)
    }
  })

  it('the feed resolves to GitHub only and e2e overrides are empty, whatever the environment says', async () => {
    const text = jsFiles(join(out, 'main')).map((f) => readFileSync(f, 'utf8')).join('\n')
    expect(text).toContain('https://github.com/egorka-dino/mc-world-launcher/releases/latest/download')
    expect(text).toContain('https://mc-world.egorka.fun/api/launcher/servers')
    for (const value of Object.values(E2E_ENV)) if (/^(\/|http)/.test(value)) expect(text).not.toContain(value)
  })

  it('main embeds the update public key and never a private key', () => {
    const text = jsFiles(join(out, 'main')).map((f) => readFileSync(f, 'utf8')).join('\n')
    expect(text).toMatch(/MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=/) // ed25519 SubjectPublicKeyInfo, base64
    expect(text).not.toMatch(/MC4CAQAwBQYDK2VwBCIEI|MCWL_UPDATE_SIGNING_KEY/)
  })

  it('the window takes pictures only from the site and Modrinth', () => {
    expect(readFileSync(join(out, 'renderer', 'index.html'), 'utf8')).toContain("img-src 'self' data: https://mc-world.egorka.fun https://cdn.modrinth.com;")
  })

  it('the renderer bundle contains no fake bridge', () => {
    const files = jsFiles(join(out, 'renderer'))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/FAKE BRIDGE|createFakeBridge|fakeBridge/)
  })

  it('the preload is a small CommonJS script without zod or schemas', () => {
    const text = readFileSync(join(out, 'preload', 'index.cjs'), 'utf8')
    expect(text.trimStart().startsWith('import ')).toBe(false)
    expect(text).toContain('contextBridge')
    expect(text).not.toMatch(/z\.object|ZodType|safeParse/)
    expect(text.length).toBeLessThan(20_000)
  })

  it('the main bundle registers every invoke channel from the contract', () => {
    const text = jsFiles(join(out, 'main')).map((f) => readFileSync(f, 'utf8')).join('\n')
    for (const channel of ['game:primary', 'session:setNickname', 'diag:collect', 'settings:update']) expect(text).toContain(channel)
  })
})
