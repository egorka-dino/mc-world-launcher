import { describe, expect, it } from 'vitest'
import { HttpVersionManifestSource } from '../../src/adapters/xmcl/versionManifest'

const RUNTIME_ALL_URL =
  'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json'

describe('real Mojang version manifest', () => {
  it('contains 1.21.1 with a 40-char sha1', async () => {
    const manifest = await new HttpVersionManifestSource().fetch()
    const v = manifest.versions.find((x) => x.id === '1.21.1')
    expect(v?.sha1).toMatch(/^[0-9a-f]{40}$/)
    expect(v?.url).toContain('piston-meta.mojang.com')
  })

  it('26.3 uses a Java runtime component Mojang publishes for macOS and Windows x64', async () => {
    const manifest = await new HttpVersionManifestSource().fetch()
    const entry = manifest.versions.find((x) => x.id === '26.3')
    expect(entry?.url).toContain('piston-meta.mojang.com')
    const version = (await (await fetch(entry!.url)).json()) as { javaVersion?: { component: string; majorVersion: number } }
    expect(version.javaVersion).toMatchObject({ component: 'java-runtime-epsilon', majorVersion: 25 })
    const all = (await (await fetch(RUNTIME_ALL_URL)).json()) as Record<string, Record<string, unknown[]>>
    for (const key of ['mac-os-arm64', 'mac-os', 'windows-x64']) {
      expect(all[key]?.['java-runtime-epsilon']?.length, key).toBeGreaterThan(0)
    }
  })
})
