import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readNbt, TAG } from '@adapters/minecraft/nbt'
import { prepareSeedWorld } from '@adapters/minecraft/seedWorld'

describe('seed save preparation', () => {
  const world = { version: '26.3', seed: '-9223372036854775808' }
  const worldId = 'mc-world-26.3-seed--9223372036854775808'
  let gameDir: string
  beforeEach(async () => { gameDir = await mkdtemp(join(tmpdir(), 'mcwl-seed-')) })
  afterEach(async () => { await rm(gameDir, { recursive: true, force: true }) })

  it('publishes one complete save and retains the signed 64-bit seed and existing files on repeat', async () => {
    expect(await Promise.all([prepareSeedWorld(gameDir, world), prepareSeedWorld(gameDir, world)])).toEqual([worldId, worldId])
    const dir = join(gameDir, 'saves', worldId)
    const generator = readNbt(gunzipSync(await readFile(join(dir, 'data', 'minecraft', 'world_gen_settings.dat')))).root.get('data')
    expect(generator?.type).toBe(TAG.Compound)
    if (generator?.type !== TAG.Compound) throw new Error('Missing world generation data')
    expect(generator.value.get('seed')).toEqual({ type: TAG.Long, value: -9223372036854775808n })
    const level = await readFile(join(dir, 'level.dat'))
    await writeFile(join(dir, 'progress'), 'saved progress')
    expect(await prepareSeedWorld(gameDir, world)).toBe(worldId)
    expect(await readFile(join(dir, 'level.dat'))).toEqual(level)
    expect(await readFile(join(dir, 'progress'), 'utf8')).toBe('saved progress')
    expect(await readdir(join(gameDir, 'saves'))).toEqual([worldId])
  })

  it('reports an occupied folder and leaves its files alone', async () => {
    const dir = join(gameDir, 'saves', worldId)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'level.dat'), 'other data')
    await expect(prepareSeedWorld(gameDir, world)).rejects.toMatchObject({ code: 'SEED_WORLD_CONFLICT' })
    expect(await readFile(join(dir, 'level.dat'), 'utf8')).toBe('other data')
    expect(await readdir(dir)).toEqual(['level.dat'])
  })
})
