import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { probeJava, XmclJavaRuntime } from '../../src/adapters/xmcl/javaRuntime'

const fake = (n: string): string => join(__dirname, '../fixtures/fake-java', n)
const shellTest = it.skipIf(process.platform === 'win32')

describe('java probe against fake executables', () => {
  shellTest.each([
    ['java-21-arm64', 21, 'arm64', '21.0.13.1'],
    ['java-17-arm64', 17, 'arm64', '17.0.15'],
    ['java-21-x64', 21, 'x64', '21.0.13'],
    ['java-8-legacy', 8, 'x64', '1.8.0_513'],
  ])('%s', async (name, major, arch, version) => {
    expect(await probeJava(fake(name))).toMatchObject({ major, arch, version, path: fake(name) })
  })

  shellTest('reads the vendor', async () => {
    expect((await probeJava(fake('java-21-arm64'))).vendor).toBe('Microsoft')
  })

  shellTest('not-java → JAVA_INVALID', async () => {
    await expect(probeJava(fake('not-java'))).rejects.toMatchObject({ code: 'JAVA_INVALID' })
  })

  it('missing file → JAVA_INVALID', async () => {
    await expect(probeJava(fake('does-not-exist'))).rejects.toMatchObject({ code: 'JAVA_INVALID' })
  })

  shellTest('a script that sleeps 20 s times out → JAVA_INVALID', async () => {
    const t = Date.now()
    await expect(probeJava(fake('java-sleep'), 300)).rejects.toMatchObject({ code: 'JAVA_INVALID' })
    expect(Date.now() - t).toBeLessThan(5000)
  })

  it('scan() on this machine never throws and returns only valid probes', async () => {
    const found = await new XmclJavaRuntime().scan()
    for (const f of found) expect(f.major).toBeGreaterThan(0)
  }, 25_000)
})
