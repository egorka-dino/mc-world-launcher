import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ERROR_CODES } from '../../src/shared/errors'
import { UPDATE_ERROR_CODES } from '../../src/shared/update'
import { DOWNLOAD_PAGE_URL } from '../../src/shared/release'
import { SCHEME } from '../../src/main/deepLink'

const read = (p: string): string => readFileSync(p, 'utf8')
const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts

describe('documentation stays true', () => {
  it('every `pnpm <script>` in the README exists in package.json', () => {
    const used = [...read('README.md').matchAll(/`pnpm ([a-z][\w:-]*)/g)].map((m) => m[1]!)
    const builtin = new Set(['install', 'exec', 'add', 'dlx'])
    expect(used.length).toBeGreaterThan(5)
    for (const name of used) if (!builtin.has(name)) expect(scripts, `pnpm ${name}`).toHaveProperty(name)
  })

  it('TROUBLESHOOTING lists every error code', () => {
    const text = read('docs/TROUBLESHOOTING.md')
    for (const code of ERROR_CODES) expect(text, code).toContain(`\`${code}\``)
  })

  it('TROUBLESHOOTING lists every UPDATE_* code and update.log', () => {
    const text = read('docs/TROUBLESHOOTING.md')
    for (const code of UPDATE_ERROR_CODES) expect(text, code).toContain(`\`${code}\``)
    expect(text).toContain('update.log')
  })

  it('the README names the URL scheme, the download page and the universal artifact', () => {
    const text = read('README.md')
    expect(text).toContain(`${SCHEME}://open`)
    expect(text).toContain(DOWNLOAD_PAGE_URL)
    expect(text).toContain('MC-World-Launcher-mac-universal.dmg')
    expect(text).not.toMatch(/mac-arm64\.dmg|mac-x64\.dmg/)
  })

  it('the README explains the Gatekeeper "Open Anyway" step and nickname login', () => {
    const text = read('README.md')
    expect(text).toContain('Всё равно открыть')
    expect(text).toContain('Конфиденциальность и безопасность')
    expect(text).toContain('Вход по нику')
  })

  it('the Russian error titles in the UI copy match the codes documented here', () => {
    const ru = read('src/renderer/i18n/ru.ts')
    for (const code of ERROR_CODES) expect(ru, code).toContain(code)
  })
})
