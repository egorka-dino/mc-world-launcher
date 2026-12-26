import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readJar } from '../../src/adapters/hosting/jarInfo'
import { mobPluginOf } from '../../src/adapters/hosting/paperServer'
import { blamed } from '../../src/adapters/hosting/startFailure'
import { modJar, pluginJar } from '../helpers/jars'
import { storedZip } from '../helpers/storedZip'

/** One packed entry, as `jar` makes it. */
function deflated(name: string, text: string): Buffer {
  const zip = storedZip({ [name]: '' }), body = Buffer.from(text), packed = deflateRawSync(body), cut = 30 + name.length
  const head = Buffer.from(zip.subarray(0, cut)), rest = Buffer.from(zip.subarray(cut))
  for (const [part, at] of [[head, 8], [rest, 10]] as const) {
    part.writeUInt16LE(8, at)
    part.writeUInt32LE(crc32(body), at + 6)
    part.writeUInt32LE(packed.length, at + 10)
    part.writeUInt32LE(body.length, at + 14)
  }
  rest.writeUInt32LE(cut + packed.length, rest.length - 6)
  return Buffer.concat([head, packed, rest])
}

describe('what a JAR says about itself', () => {
  it('reads a Fabric mod with the mods inside it', () => {
    const deep = modJar('deep'), inner = modJar('inner', { provides: ['alias'], jars: [{ file: 'deep.jar' }] }, { 'deep.jar': deep })
    const jar = modJar('Outer', { provides: ['old-name'], depends: { minecraft: '*', other: '>=1' }, jars: [{ file: 'inner.jar' }, { file: 'absent.jar' }] }, { 'inner.jar': inner })
    expect(readJar(jar, 'server-mod')).toMatchObject({ ids: ['outer', 'old-name'], inside: ['inner', 'alias', 'deep'], name: 'Мод Outer', needs: ['minecraft', 'other'], client: false })
    expect(readJar(modJar('hud', { environment: 'client' }), 'server-mod')?.client).toBe(true)
    // Fabric forgives a line break inside a text.
    expect(readJar(storedZip({ 'fabric.mod.json': '{"id":"loose","description":"two\nlines"}' }), 'server-mod')).toMatchObject({ ids: ['loose'], description: 'two lines' })
  })

  it('reads plugins of Bukkit and Paper, packed too', () => {
    expect(readJar(deflated('plugin.yml', 'name: Packed\nmain: a.B\ndepend: [Vault, WorldEdit]\n'), 'plugin')).toMatchObject({ name: 'Packed', needs: ['Vault', 'WorldEdit'] })
    const paper = 'name: New\nmain: a.B\nversion: 2\ndependencies:\n  server:\n    Must: {load: BEFORE}\n    Can: {required: false}\n'
    expect(readJar(storedZip({ 'paper-plugin.yml': paper, 'plugin.yml': 'name: Old\nmain: a.B' }), 'plugin')).toMatchObject({ ids: ['new'], version: '2', needs: ['Must'] })
  })

  it('takes neither the other kind nor a spoiled file', () => {
    expect(readJar(modJar('mod'), 'plugin')).toBeNull()
    expect(readJar(pluginJar('Plugin'), 'server-mod')).toBeNull()
    const good = pluginJar('Plugin')
    for (const bad of [Buffer.alloc(0), Buffer.from('not a zip'), good.subarray(0, -10), good.subarray(20), storedZip({ 'plugin.yml': 'name: [' }), storedZip({ 'plugin.yml': 'name: NoMain' }), storedZip({ 'META-INF/mods.toml': 'forge' })]) {
      expect(readJar(bad, 'plugin')).toBeNull()
    }
  })

  it('knows the pinned plugins by what is inside, whatever the file is called', () => {
    const of = (name: string, jar: Buffer) => mobPluginOf(name, readJar(jar, 'plugin'))?.title
    expect(of('anything.jar', pluginJar('BetterModel'))).toBe('BetterModel')
    expect(of('fork.jar', pluginJar('Fork', 'provides: [BetterMob]\n'))).toBe('BetterMob')
    expect(of('bettermodel-addon.jar', pluginJar('Addon'))).toBeUndefined()
    expect(of('bettermob-9.jar', Buffer.from('unreadable'))).toBe('BetterMob')
  })
})

describe('whom a log blames for a failed start', () => {
  // The lines of Fabric Loader 0.20.1 on 26.3.
  it('Fabric names the mod', () => {
    expect(blamed('server-mod', ['[15:30:12] [main/ERROR]: Failed to start the minecraft server', "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'badmod' at 'bad.Bad'!"]).ids).toEqual(['badmod'])
    expect(blamed('server-mod', ['[15:30:25] [main/ERROR]: Incompatible mods found!', "\t - Mod 'Голодный мод' (needy) 1.0.0 requires any version of nothere, which is missing!"]).ids).toEqual(['needy'])
    expect(blamed('server-mod', ['org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError', 'Caused by: Mixin apply for mod broken-mixins failed broken.mixins.json:A from mod broken-mixins -> net.minecraft.B']).ids).toEqual(['broken-mixins'])
  })

  it('Paper names the file in the trace of the error that ended it', () => {
    const fatal = ['[15:31:10 ERROR]: Encountered an unexpected exception', 'java.lang.IllegalStateException: no', '\tat generator.jar//a.World.generate(World.java:1) ~[?:?]', '\tat net.minecraft.server.Main.main(Main.java:5) ~[paper-26.3.jar:?]', '[15:31:11 INFO]: Stopping server', '\tat other.jar//b.C.stop(C.java:1) ~[?:?]']
    expect(blamed('plugin', fatal).files).toEqual(['generator.jar'])
  })

  it('does not guess', () => {
    // Paper goes on without a plugin that could not be enabled: something else has ended the server.
    expect(blamed('plugin', ['[15:31:10 ERROR]: Error occurred while enabling BadPlugin v1.0 (Is it up to date?)', 'java.lang.IllegalStateException: broken', '\tat bad.jar//bad.Bad.onEnable(Bad.java:1) ~[?:?]', '[15:31:12 ERROR]: Failed to bind to port'])).toEqual({ ids: [], files: [] })
    expect(blamed('server-mod', ['[main/INFO]: Loading 64 mods:', '\t- badmod 1.0.0', '[main/ERROR]: Failed to start the minecraft server', 'java.net.BindException: Address already in use'])).toEqual({ ids: [], files: [] })
  })
})
