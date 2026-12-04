import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DMG_NAME, ZIP_NAME, parseLatestMac, verifyAssets } from '../../scripts/verify-release-assets.mjs'

function dist(over: { yml?: (zip: string, dmg: string) => string; zip?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mcwl-assets-'))
  const zip = 'zip bytes'
  const dmg = 'dmg bytes!'
  writeFileSync(join(dir, ZIP_NAME), over.zip ?? zip)
  writeFileSync(join(dir, DMG_NAME), dmg)
  const h = (s: string) => createHash('sha512').update(s).digest('base64')
  const yml = over.yml ?? ((z, d) => `version: 0.2.1
files:
  - url: ${ZIP_NAME}
    sha512: ${h(z)}
    size: ${z.length}
  - url: ${DMG_NAME}
    sha512: ${h(d)}
    size: ${d.length}
path: ${ZIP_NAME}
sha512: ${h(z)}
releaseDate: '2026-12-04T10:00:00.000Z'
`)
  writeFileSync(join(dir, 'latest-mac.yml'), yml(zip, dmg))
  return dir
}

describe('verify-release-assets', () => {
  it('passes for a consistent folder', () => expect(verifyAssets(dist(), '0.2.1')).toEqual([]))
  it('parses electron-builder output (top-level path/sha512 are not file entries)', () => {
    const p = parseLatestMac(readFileSync0())
    expect(p.files).toHaveLength(2)
  })
  it('a truncated zip (size and hash differ from the announcement) fails', () => {
    const problems = verifyAssets(dist({ zip: 'zip byt' }), '0.2.1')
    expect(problems.join('\n')).toMatch(/size 7 differs/)
    expect(problems.join('\n')).toMatch(/SHA-512 differs/)
  })
  it('another version, a missing zip entry and a foreign file name fail', () => {
    expect(verifyAssets(dist(), '0.2.2').join()).toMatch(/is not 0\.2\.2/)
    expect(verifyAssets(dist({ yml: () => `version: 0.2.1\nfiles:\n  - url: ${DMG_NAME}\n    sha512: x\n    size: 1\n` }), '0.2.1').join()).toMatch(/does not list/)
    expect(verifyAssets(dist({ yml: () => `version: 0.2.1\nfiles:\n  - url: ../x.zip\n    sha512: x\n    size: 1\n  - url: ${ZIP_NAME}\n    sha512: x\n    size: 1\n` }), '0.2.1').join()).toMatch(/plain file name/)
  })
  it('a missing file fails', () => {
    const dir = dist()
    expect(verifyAssets(join(dir, 'nowhere'), '0.2.1').join()).toMatch(/missing/)
  })
})

function readFileSync0(): string {
  return `version: 0.2.1\nfiles:\n  - url: a.zip\n    sha512: aaa\n    size: 1\n  - url: b.dmg\n    sha512: bbb\n    size: 2\npath: a.zip\nsha512: aaa\nreleaseDate: x\n`
}
