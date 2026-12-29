import { readFileSync } from 'node:fs'
import semver from 'semver'
import { describe, expect, it } from 'vitest'
import { UPDATE_FEED_URL } from '../../src/shared/release'

// electron-builder.yml is read as text: the only YAML parser available is a transitive one, and a new dependency is not worth these checks.
const config = readFileSync('electron-builder.yml', 'utf8').replaceAll('\r\n', '\n')
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string>; version: string }
const FEED_URL = UPDATE_FEED_URL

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

  it('ships the swap script of the in-place updater in Resources', () => {
    expect(config).toMatch(/^ {2}extraResources:\n {4}- from: build\/mac-apply-update\.sh\n {6}to: mac-apply-update\.sh$/m)
  })

  it('lets the game started from it ask for the microphone', () => {
    expect(config).toMatch(/^ {2}extendInfo:\n {4}NSMicrophoneUsageDescription: \S.+$/m)
    expect(readFileSync('build/entitlements.mac.plist', 'utf8')).toMatch(/<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/)
  })

  it('publishes through the generic provider at the release feed', () => {
    expect(config).toMatch(new RegExp(`^publish:\\n {2}provider: generic\\n {2}url: ${FEED_URL.replaceAll('.', '\\.')}$`, 'm'))
  })
})

describe('package.json (v0.2)', () => {
  it('is version 0.2.x or later', () => {
    expect(semver.valid(pkg.version)).toBe(pkg.version)
    expect(semver.satisfies(pkg.version, '>=0.2.0')).toBe(true)
  })

  it('every mac dist script builds universal; the local ones ad-hoc sign', () => {
    for (const name of ['dist:mac', 'dist:mac:dir', 'dist:mac:signed']) expect(pkg.scripts[name], name).toContain('--universal')
    for (const name of ['dist:mac', 'dist:mac:dir']) expect(pkg.scripts[name], name).toContain('MCWL_ADHOC_SIGN=1')
  })
})

describe('release workflow (D8: CI publishes, guarded)', () => {
  const wf = readFileSync('.github/workflows/release.yml', 'utf8').replaceAll('\r\n', '\n')
  it('ends with a published release (a draft only while the assets are uploaded and checked)', () => {
    expect(wf).toContain('gh release create')
    expect(wf).toContain('--draft=false')
  })
  it('refuses to publish when the tag, the feed version or the assets do not line up', () => {
    expect(wf).toContain('does not match package.json version')
    expect(wf).toContain('verify-release-assets.mjs assets')
    expect(wf).toContain('release $TAG already exists')
    expect(wf).toMatch(/release:\n {4}needs: \[build, windows\]/)
  })
  it('publishes the Windows installer under its fixed name and lists it in SHA256SUMS.txt', () => {
    const name = 'MC-World-Launcher-windows-x64-setup.exe'
    expect(config).toContain('artifactName: MC-World-Launcher-windows-${arch}-setup.${ext}')
    const sums = wf.slice(wf.indexOf('shasum -a 256'), wf.indexOf('> SHA256SUMS.txt'))
    expect(sums).toContain(name)
    expect(wf).toContain(`assets/${name} \\`)
    expect(wf.slice(wf.indexOf('want="'))).toMatch(new RegExp(`^want="[^"]*${name.replaceAll('.', '\\.')}`))
  })
  it('a manual run is a dry run: it builds from main and never publishes', () => {
    expect(wf).toContain('a manual run is only allowed from main')
    expect(wf).toMatch(/if: github\.event_name == 'push'/)
    expect(wf).not.toContain('dry_run')
  })
})
