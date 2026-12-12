import { describe, expect, it } from 'vitest'
import { CSL_LOADLIST, OWN_MOD_PREFIX, cslConfig, fabricVersionJson, ownModFileName, planMods } from '../../src/core/skins'
import { SKINS_CSL_ROOT, SKIN_PINS, headUrl, skinsSupported } from '../../src/shared/skins'
import { SUPPORTED_VERSIONS } from '../../src/shared/versions'

describe('pinned Fabric and CustomSkinLoader', () => {
  it('covers every verified game version', () => {
    for (const v of SUPPORTED_VERSIONS) expect(skinsSupported(v)).toBe(true)
  })

  it('has no Fabric for versions that are not pinned (they run vanilla)', () => {
    expect(skinsSupported('1.20.1')).toBe(false)
    expect(skinsSupported('26.4-rc-1')).toBe(false)
    expect(skinsSupported('constructor')).toBe(false)
    expect(skinsSupported('toString')).toBe(false)
  })

  it('pins every file by size, SHA-1 and SHA-256 on the expected hosts', () => {
    const files = [SKIN_PINS.customSkinLoader, ...Object.values(SKIN_PINS.libraries)]
    for (const f of files) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(f.sha1).toMatch(/^[0-9a-f]{40}$/)
      expect(f.size).toBeGreaterThan(0)
      expect(new URL(f.url).protocol).toBe('https:')
    }
    for (const lib of Object.values(SKIN_PINS.libraries)) {
      expect(new URL(lib.url).host).toBe('maven.fabricmc.net')
      expect(lib.url.endsWith(lib.path)).toBe(true)
      expect(lib.path).not.toMatch(/\.\.|^\/|\\/)
    }
    expect(new URL(SKIN_PINS.customSkinLoader.url).host).toBe('cdn.modrinth.com')
    expect(SKIN_PINS.customSkinLoader.sha256).toBe('c8769a38b3cc1da2a7b2f5827d1a53a24cd1ef6d0784b1eb545569f5882a2ffb')
  })

  it('every profile lists only pinned libraries, including the loader itself', () => {
    for (const [game, p] of Object.entries(SKIN_PINS.profiles)) {
      expect(p.id).toBe(`fabric-loader-${SKIN_PINS.fabricLoader}-${game}`)
      for (const name of p.libraries) expect(SKIN_PINS.libraries[name]).toBeDefined()
      expect(p.libraries).toContain(`net.fabricmc:fabric-loader:${SKIN_PINS.fabricLoader}`)
    }
  })
})

describe('fabricVersionJson', () => {
  it('builds a profile that inherits the vanilla version, with pinned downloads', () => {
    const out = fabricVersionJson('26.3', SKIN_PINS)!
    expect(out.id).toBe('fabric-loader-0.20.1-26.3')
    const json = JSON.parse(out.json)
    expect(json).toMatchObject({ id: out.id, inheritsFrom: '26.3', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient' })
    const loader = json.libraries.find((l: { name: string }) => l.name === 'net.fabricmc:fabric-loader:0.20.1')
    const pin = SKIN_PINS.libraries['net.fabricmc:fabric-loader:0.20.1']!
    expect(loader.downloads.artifact).toEqual({ path: pin.path, url: pin.url, sha1: pin.sha1, size: pin.size })
  })

  it('is stable (the file is only rewritten when the pins change)', () => {
    expect(fabricVersionJson('1.21.1', SKIN_PINS)!.json).toBe(fabricVersionJson('1.21.1', SKIN_PINS)!.json)
  })

  it('returns null for a version without Fabric', () => {
    expect(fabricVersionJson('1.20.1', SKIN_PINS)).toBeNull()
  })
})

describe('cslConfig', () => {
  it('a new config asks MC-World first, then Mojang', () => {
    const c = JSON.parse(cslConfig(null, SKIN_PINS.customSkinLoader))
    expect(c.loadlist).toEqual([
      { name: 'MCWorld', type: 'CustomSkinAPI', root: 'https://mc-world.egorka.fun/api/skins/csl/' },
      { name: 'Mojang', type: 'MojangAPI' },
    ])
    expect(c.version).toBe('15.1')
    expect(c.buildNumber).toBe(0)
    expect(SKINS_CSL_ROOT.endsWith('/')).toBe(true)
  })

  it('keeps the player\'s other settings and the mod\'s own version, replaces the load list', () => {
    const existing = JSON.stringify({ version: '15.1', buildNumber: 41, enableCape: false, cacheExpiry: 60, loadlist: [{ name: 'LittleSkin', type: 'CustomSkinAPI', root: 'https://littleskin.cn/csl/' }] })
    const c = JSON.parse(cslConfig(existing, SKIN_PINS.customSkinLoader))
    expect(c).toMatchObject({ version: '15.1', buildNumber: 41, enableCape: false, cacheExpiry: 60 })
    expect(c.loadlist).toEqual(CSL_LOADLIST)
  })

  it('a broken or non-object file starts fresh', () => {
    for (const bad of ['{not json', '[]', 'null', '"x"']) expect(JSON.parse(cslConfig(bad, SKIN_PINS.customSkinLoader)).loadlist).toEqual(CSL_LOADLIST)
  })
})

describe('planMods', () => {
  const want = ownModFileName(SKIN_PINS.customSkinLoader)

  it('our file has our prefix', () => {
    expect(want).toBe(`${OWN_MOD_PREFIX}CustomSkinLoader_Universal-15.1.jar`)
  })

  it('adds our jar and leaves the player\'s mods alone', () => {
    expect(planMods(['sodium.jar', 'notes.txt'], [], want)).toEqual({ install: true, remove: [], managed: [want], playerCopy: null })
  })

  it('removes our older jar after an update, never a player file with a similar name', () => {
    const old = `${OWN_MOD_PREFIX}CustomSkinLoader_Universal-15.0.jar`
    const plan = planMods([old, want, `${OWN_MOD_PREFIX}other.jar`], [old, want], want)
    expect(plan.remove).toEqual([old])
    expect(plan.managed).toEqual([want])
  })

  it('a name we never wrote is not removed even with our prefix', () => {
    expect(planMods([`${OWN_MOD_PREFIX}CustomSkinLoader_Universal-14.0.jar`], [], want).remove).toEqual([])
  })

  it('the player\'s own CustomSkinLoader wins: ours is not added and our old copy is removed', () => {
    const plan = planMods(['CustomSkinLoader_Fabric-14.20.jar', want], [want], want)
    expect(plan).toEqual({ install: false, remove: [want], managed: [], playerCopy: 'CustomSkinLoader_Fabric-14.20.jar' })
  })

  it('a disabled copy of the mod does not count', () => {
    expect(planMods(['CustomSkinLoader.jar.disabled'], [], want).install).toBe(true)
  })
})

describe('headUrl', () => {
  it('asks the site for a valid nickname', () => {
    expect(headUrl('Alex_99')).toBe('https://mc-world.egorka.fun/api/skins/head/Alex_99.png?size=64')
    expect(headUrl('Alex_99', 32)).toBe('https://mc-world.egorka.fun/api/skins/head/Alex_99.png?size=32')
  })

  it('no URL without a usable nickname (the default head is shown)', () => {
    for (const nick of [null, undefined, '', 'a/../b', 'имя', 'x'.repeat(17), 'a b']) expect(headUrl(nick)).toBeNull()
  })
})
