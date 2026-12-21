import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (f: string) => readFileSync(`.github/workflows/${f}`, 'utf8').replaceAll('\r\n', '\n')
const workflows = { 'ci.yml': read('ci.yml'), 'release.yml': read('release.yml') }

describe('GitHub workflows', () => {
  it.each(Object.entries(workflows))('%s: every action is pinned to a full commit SHA, every checkout drops credentials', (_n, text) => {
    const uses = [...text.matchAll(/^\s*- uses: (\S+)/gm)].map((m) => m[1]!)
    expect(uses.length).toBeGreaterThan(0)
    for (const u of uses) expect(u, u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)
    for (const c of text.split('actions/checkout@').slice(1)) expect(c.slice(0, 300)).toContain('persist-credentials: false')
  })

  const release = workflows['release.yml']
  it('the update-manifest signing key is referenced exactly once, in the release job, in one step', () => {
    const refs = [...release.matchAll(/secrets\.MCWL_UPDATE_SIGNING_KEY/g)]
    expect(refs).toHaveLength(1)
    const releaseJob = release.slice(release.indexOf('\n  release:'))
    expect(releaseJob).toContain('secrets.MCWL_UPDATE_SIGNING_KEY')
    expect(release.slice(0, release.indexOf('\n  release:'))).not.toContain('MCWL_UPDATE_SIGNING_KEY')
  })

  it('both jobs run in the protected `release` environment; only the release job can write', () => {
    expect(release.match(/environment: release/g)).toHaveLength(2)
    expect(release.match(/contents: write/g)).toHaveLength(1)
    expect(release.slice(0, release.indexOf('\n  release:'))).not.toContain('contents: write')
  })

  it('builds only commits reachable from main; a manual run is a dry run from main', () => {
    expect(release).toContain('merge-base --is-ancestor "$GITHUB_SHA" origin/main')
    expect(release).toContain('refs/heads/main')
    expect(release).toMatch(/if: github\.event_name == 'push'/)
  })

  it('creates the release with --verify-tag as a draft, distinguishes API failures from "not found" and publishes after the asset check', () => {
    expect(release).toContain('--verify-tag')
    expect(release).toContain('--draft')
    expect(release).toContain('--draft=false')
    expect(release).not.toMatch(/gh release view [^\n]*>\/dev\/null 2>&1/) // the old "any failure means absent" test
    expect(release).toContain('update-manifest.json.sig')
  })

  it('secrets are read only after the checks: the signing step comes after tests, the bundle check and the build', () => {
    const at = (s: string) => release.indexOf(s)
    expect(at('pnpm typecheck && pnpm lint && pnpm test')).toBeLessThan(at('secrets.CSC_LINK'))
    expect(at('production-bundle.test.ts')).toBeLessThan(at('secrets.CSC_LINK'))
    expect(at('secrets.CSC_LINK')).toBeLessThan(at('electron-builder --mac'))
  })

  it('verifies the zip (extracted) and the dmg, and the feed against the real files', () => {
    expect(release).toContain('verify-release-assets.mjs')
    expect(release).toContain('ditto -x -k dist/MC-World-Launcher-mac-universal.zip')
    expect(release.match(/verify-mac-app\.sh/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('publishes the player changelog and signs the history linked by the macOS update', () => {
    expect(release).toContain('scripts/release-notes.mjs CHANGELOG.md "$version" assets/release-history.json > release-notes.md')
    expect(release).toContain('--notes-file release-notes.md')
    expect(release).toContain('--notes assets/release-history.json')
    expect(release).toContain('--windows --notes assets/release-history.json')
  })

  it('CI runs the production-bundle check on the folder it just built', () => {
    expect(workflows['ci.yml']).toContain('MCWL_BUNDLE_OUT=out pnpm exec vitest run tests/unit/production-bundle.test.ts')
  })

  it('macOS jobs take their runner from pick-runner (Mac if idle, else cloud); Windows and ubuntu jobs keep their runners', () => {
    const runsOn = 'runs-on: ${{ fromJSON(needs.pick-runner.outputs.runs-on) }}'
    expect(workflows['ci.yml'].split(runsOn)).toHaveLength(4) // check, mac, network
    expect(release.split(runsOn)).toHaveLength(2) // build
    for (const text of Object.values(workflows)) {
      expect(text).toContain('node scripts/pick-runner.mjs')
      expect(text.match(/needs: pick-runner/g)).toHaveLength(text === release ? 1 : 3)
      expect(text.match(/RUNNER_CHECK_TOKEN: \$\{\{ secrets\.RUNNER_CHECK_TOKEN \}\}/g)).toHaveLength(1)
    }
    for (const text of Object.values(workflows)) {
      expect(text).not.toMatch(/runs-on: macos/)
      expect(text).not.toMatch(/pull_request_target|issue_comment|workflow_run/) // outside code would run with secrets
    }
    expect(workflows['ci.yml']).toContain('runs-on: windows-latest')
    expect(release).toContain('runs-on: windows-latest')
    expect(release).toContain('runs-on: ubuntu-latest')
  })
})
