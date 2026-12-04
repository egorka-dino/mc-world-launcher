import { mkdirSync, mkdtempSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertAllowedGameDir, assertSafeGameTree, resolvePaths } from '../../src/adapters/paths'
import { LauncherError } from '../../src/shared/errors'

let home: string
beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'mcwl-home-')))
  mkdirSync(join(home, 'Library', 'Application Support', 'minecraft', 'saves'), { recursive: true })
  mkdirSync(join(home, 'Library', 'Application Support', 'tlauncher'), { recursive: true })
  mkdirSync(join(home, 'Library', 'Application Support', 'MC World Launcher'), { recursive: true })
})
afterAll(() => undefined)

const code = (dir: string): string | undefined => {
  try { assertAllowedGameDir(dir, home) } catch (e) { return e instanceof LauncherError ? e.code : String(e) }
  return undefined
}
const as = (...p: string[]): string => join(home, 'Library', 'Application Support', ...p)
const linkType = process.platform === 'win32' ? 'junction' : 'dir'

describe('resolvePaths', () => {
  it('derives every directory from userData', () => {
    const userData = as('MC World Launcher')
    const p = resolvePaths(userData)
    expect(p.configFile).toBe(join(userData, 'config.json'))
    expect(p.defaultGameDir).toBe(join(userData, 'game'))
    expect(p.runtimesDir).toBe(join(userData, 'runtimes'))
    expect(p.launcherLog).toBe(join(userData, 'logs', 'launcher.log'))
    expect(p.manifestCache).toBe(join(userData, 'cache', 'version_manifest_v2.json'))
  })
})

describe('assertAllowedGameDir', () => {
  it('rejects the official launcher dir, its subdirs and TLauncher', () => {
    expect(code(as('minecraft'))).toBe('GAME_DIR_FORBIDDEN')
    expect(code(as('minecraft', 'subdir'))).toBe('GAME_DIR_FORBIDDEN')
    expect(code(as('minecraft', 'saves'))).toBe('GAME_DIR_FORBIDDEN')
    expect(code(as('tlauncher'))).toBe('GAME_DIR_FORBIDDEN')
    expect(code(join(home, '.minecraft', 'x'))).toBe('GAME_DIR_FORBIDDEN')
  })
  it('is case-insensitive', () => {
    expect(code(as('Minecraft'))).toBe('GAME_DIR_FORBIDDEN')
    expect(code(as('TLauncher', 'x'))).toBe('GAME_DIR_FORBIDDEN')
  })
  it('rejects a symlink pointing into a forbidden dir', () => {
    const link = join(home, 'linkToMc')
    symlinkSync(as('minecraft'), link, linkType)
    expect(code(link)).toBe('GAME_DIR_FORBIDDEN')
    expect(code(join(link, 'saves'))).toBe('GAME_DIR_FORBIDDEN')
  })
  it('accepts the default game dir, siblings and similarly named dirs', () => {
    expect(code(as('MC World Launcher', 'game'))).toBeUndefined()
    expect(code(as('minecraft-copy'))).toBeUndefined()
    expect(code(join(home, 'Games', 'mc'))).toBeUndefined()
  })
  it('handles the Windows-style AppData roots when given', () => {
    expect(() => assertAllowedGameDir(join(home, 'AppData', '.minecraft', 'x'), home, join(home, 'AppData'))).toThrow(LauncherError)
  })
})

describe('assertSafeGameTree (review finding 2)', () => {
  const tree = (name: string): string => {
    const dir = join(home, 'Games', name)
    mkdirSync(dir, { recursive: true })
    return dir
  }
  const code2 = (dir: string): string | undefined => {
    try { assertSafeGameTree(dir, home) } catch (e) { return e instanceof LauncherError ? e.code : String(e) }
    return undefined
  }
  it('accepts a plain tree, a tree that does not exist yet and harmless links', () => {
    expect(code2(tree('plain'))).toBeUndefined()
    expect(code2(join(home, 'Games', 'not-created-yet'))).toBeUndefined()
    const dir = tree('harmless')
    mkdirSync(join(home, 'elsewhere'), { recursive: true })
    symlinkSync(join(home, 'elsewhere'), join(dir, 'saves'), linkType)
    expect(code2(dir)).toBeUndefined()
  })
  it('refuses a link inside the game folder that leads into the official launcher folder', () => {
    for (const name of ['versions', 'assets', 'libraries', 'saves']) {
      const dir = tree(`linked-${name}`)
      symlinkSync(as('minecraft', 'saves'), join(dir, name), linkType)
      expect(code2(dir), name).toBe('GAME_DIR_FORBIDDEN')
    }
  })
  it('notices a link that appears AFTER the folder was accepted', () => {
    const dir = tree('swapped-later')
    expect(code2(dir)).toBeUndefined()
    symlinkSync(as('tlauncher'), join(dir, 'versions'), linkType)
    expect(code2(dir)).toBe('GAME_DIR_FORBIDDEN')
  })
  it('still refuses the forbidden folder itself', () => {
    expect(code2(as('minecraft'))).toBe('GAME_DIR_FORBIDDEN')
  })
})
