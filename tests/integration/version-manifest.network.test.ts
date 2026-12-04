import { describe, expect, it } from 'vitest'
import { HttpVersionManifestSource } from '../../src/adapters/xmcl/versionManifest'

describe('real Mojang version manifest', () => {
  it('contains 1.21.1 with a 40-char sha1', async () => {
    const manifest = await new HttpVersionManifestSource().fetch()
    const v = manifest.versions.find((x) => x.id === '1.21.1')
    expect(v?.sha1).toMatch(/^[0-9a-f]{40}$/)
    expect(v?.url).toContain('piston-meta.mojang.com')
  })
})
