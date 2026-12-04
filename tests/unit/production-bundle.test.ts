import { execSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const out = resolve('out')
const jsFiles = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(c|m)?js$/.test(e.name)).map((e) => join(e.parentPath, e.name)) : []

describe('production bundle', () => {
  beforeAll(() => {
    // Always rebuild: `pnpm dev` also writes development output into out/, which must not be what we inspect.
    execSync('pnpm build', { stdio: 'pipe' })
  }, 180_000)

  it('main contains no dev-only hooks (MCWL_FAKE_ERROR) and no developer offline switch', () => {
    const files = jsFiles(join(out, 'main'))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      expect(text, f).not.toContain('MCWL_FAKE_ERROR')
      expect(text, f).not.toMatch(/dev-offline|MCWL_DEV_OFFLINE/)
      // The feed override exists only in `--mode e2e` builds; a release can never be pointed at another feed.
      expect(text, f).not.toMatch(/MCWL_UPDATE_FEED_URL|MCWL_E2E_|__MCWL_E2E__/)
    }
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
