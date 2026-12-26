import { describe, expect, it } from 'vitest'
import { PROTOCOL_RELEASES, compareVersions, protocolOf, usesQuickPlay, versionForServer } from '../../src/shared/protocolVersions'
import { SUPPORTED_VERSIONS } from '../../src/shared/versions'

/** Newest first, as the manifest lists them; 27.1 is newer than the table. */
const releases = ['27.1', ...Object.keys(PROTOCOL_RELEASES).map(Number).sort((a, b) => b - a).flatMap((p) => PROTOCOL_RELEASES[p]!)]
const choose = (protocol: number, name = '', selected = '26.3', asked = 777) => versionForServer({ protocol, name, asked }, releases, selected)

describe('protocol → release', () => {
  it('the table has every verified version, no release twice, and grows with the protocol', () => {
    for (const v of SUPPORTED_VERSIONS) expect(protocolOf(v)).toBeDefined()
    const all = Object.entries(PROTOCOL_RELEASES).flatMap(([p, vs]) => vs.map((v) => [Number(p), v] as const))
    expect(new Set(all.map(([, v]) => v)).size).toBe(all.length)
    const sorted = [...all].sort((a, b) => compareVersions(a[1], b[1])).map(([p]) => p)
    expect(sorted).toEqual([...sorted].sort((a, b) => a - b))
  })

  it.each([
    ['one release for the protocol', 774, 'Paper 1.21.11', '1.21.11'],
    ['the protocol decides over an advertisement', 754, '§aЛучший сервер 1.8-26.3!', '1.16.5'],
    ['of several releases, a verified one', 767, '', '1.21.1'],
    ['of several releases, the named one', 47, 'Spigot 1.8.8', '1.8.8'],
    ['of several releases, the newest one', 47, '', '1.8.9'],
    ['a new release the table does not know', 900, 'Paper 27.1', '27.1'],
    ['a proxy without a protocol: the range includes the selected version', -1, 'Velocity 1.7.2-26.3', '26.3'],
    ['a proxy without a protocol: a family', -1, '1.20.x', '1.20.6'],
    ['nothing usable', -1, 'Лучший сервер', null],
    ['a snapshot protocol', 0x40000123, '26w14a', null],
  ])('%s', (_name, protocol, text, expected) => expect(choose(protocol, text)).toBe(expected))

  it('a server that accepts every version (it repeats the asked protocol) gets the selected one', () => {
    expect(choose(777, 'Requires MC 1.8 / 1.21')).toBe('26.3')
    expect(choose(767, 'BungeeCord 1.8.x-26.x', '1.21', 767)).toBe('1.21')
  })

  it('a translator that repeats the asked protocol but names its own release gets that release', () => {
    expect(choose(777, 'Paper 1.21.4')).toBe('1.21.4')
    expect(choose(777, 'Paper 1.21.4', '26.3', 774)).toBe('26.3') // not an echo: the server really speaks it
  })

  it('only installable releases are chosen', () => {
    expect(versionForServer({ protocol: 774, name: '1.21.11', asked: 777 }, ['26.3'], '26.3')).toBeNull()
    expect(versionForServer({ protocol: 774, name: '', asked: 777 }, [], '26.3')).toBeNull()
  })

  it('Quick Play exists since 1.20', () => {
    expect(['1.20', '1.21.11', '27.1'].map(usesQuickPlay)).toEqual([true, true, true])
    expect(['1.19.4', '1.8.9'].map(usesQuickPlay)).toEqual([false, false])
  })
})
