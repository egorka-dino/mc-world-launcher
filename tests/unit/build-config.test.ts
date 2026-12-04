import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// electron-builder.yml is read as text: the only YAML parser available is a transitive one, and a new dependency is not worth these checks.
const config = readFileSync('electron-builder.yml', 'utf8')
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string>; version: string }
// TODO(V05): compare with UPDATE_FEED_URL from src/shared/release.ts instead of the literal.
const FEED_URL = 'https://github.com/egorka-dino/mc-world-launcher/releases/latest/download'

describe('electron-builder.yml (v0.2 release shape)', () => {
  it('registers the mcworld-launcher:// scheme', () => {
    expect(config).toMatch(/^protocols:\n {2}- name: MC World Launcher\n {4}schemes:\n {6}- mcworld-launcher$/m)
  })

  it('uses stable artifact names without a version', () => {
    expect(config).toMatch(/^artifactName: MC-World-Launcher-\$\{os\}-\$\{arch\}\.\$\{ext\}$/m)
  })

  it('builds dmg and zip as universal', () => {
    expect(config).toMatch(/- target: dmg\n {6}arch: universal\n {4}- target: zip\n {6}arch: universal/)
  })

  it('publishes through the generic provider at the release feed', () => {
    expect(config).toMatch(new RegExp(`^publish:\\n {2}provider: generic\\n {2}url: ${FEED_URL.replaceAll('.', '\\.')}$`, 'm'))
  })
})

describe('package.json (v0.2)', () => {
  it('is version 0.2.x or later', () => {
    expect(pkg.version).toMatch(/^0\.(?:[2-9]|\d{2,})\.\d+$/)
  })

  it('every mac dist script builds universal; the local ones ad-hoc sign', () => {
    for (const name of ['dist:mac', 'dist:mac:dir', 'dist:mac:signed']) expect(pkg.scripts[name], name).toContain('--universal')
    for (const name of ['dist:mac', 'dist:mac:dir']) expect(pkg.scripts[name], name).toContain('MCWL_ADHOC_SIGN=1')
  })
})
