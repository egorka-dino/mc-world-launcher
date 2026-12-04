import { execSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const preload = resolve('out/preload/index.cjs')
const html = resolve('out/renderer/index.html')

describe('production build format', () => {
  beforeAll(() => {
    // `pnpm test` runs before `pnpm build` in the S00 acceptance order, so build when output is missing.
    if (!existsSync(preload) || !existsSync(html)) execSync('pnpm build', { stdio: 'pipe' })
  }, 180_000)

  it('emits the preload script as CommonJS (sandboxed preloads cannot be ESM)', () => {
    expect(existsSync(preload)).toBe(true)
    expect(readFileSync(preload, 'utf8').trimStart().startsWith('import ')).toBe(false)
  })

  it('keeps the strict CSP in the built index.html', () => {
    const csp = /Content-Security-Policy"\s+content="([^"]*)"/.exec(readFileSync(html, 'utf8'))?.[1]
    expect(csp).toContain("default-src 'self'")
    expect(csp).not.toContain('unsafe-eval')
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/)
  })
})
