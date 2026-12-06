import { lstatSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { LauncherError } from '@shared/errors'
import { SEED_WORLD_VERSION, seedWorldSchema } from '@shared/seedWorld'
import type { SeedWorld } from '@shared/seedWorld'
import { TAG, nbtByte, nbtString, readNbt, writeNbt } from './nbt'
import type { NbtTag } from './nbt'

// From the 26.3 client JAR's version.json and data/minecraft/worldgen/world_preset/normal.json.
const WORLD_DATA_VERSION = 5023
const WORLD_GEN_FILE = join('data', 'minecraft', 'world_gen_settings.dat')
const compound = (entries: Record<string, NbtTag>): Extract<NbtTag, { type: 10 }> =>
  ({ type: TAG.Compound, value: new Map(Object.entries(entries)) })
const int = (value: number): NbtTag => ({ type: TAG.Int, value })
const long = (value: bigint): NbtTag => ({ type: TAG.Long, value })

function noiseDimension(dimension: string, settings: string, biomeSource: NbtTag): NbtTag {
  return compound({
    type: nbtString(`minecraft:${dimension}`),
    generator: compound({
      type: nbtString('minecraft:noise'),
      biome_source: biomeSource,
      settings: nbtString(`minecraft:${settings}`),
    }),
  })
}

function multiNoise(preset: string): NbtTag {
  return compound({ type: nbtString('minecraft:multi_noise'), preset: nbtString(`minecraft:${preset}`) })
}

function worldFiles(world: SeedWorld): { level: Uint8Array; generator: Uint8Array } {
  const level = compound({
    Data: compound({
      DataVersion: int(WORLD_DATA_VERSION),
      Version: compound({
        Name: nbtString(world.version), Id: int(WORLD_DATA_VERSION), Series: nbtString('main'), Snapshot: nbtByte(0),
      }),
      version: int(19133), // Anvil storage format
      LevelName: nbtString(`Сид ${world.seed}`),
      LastPlayed: long(BigInt(Date.now())),
      difficulty_settings: compound({ difficulty: nbtString('normal'), hardcore: nbtByte(0), locked: nbtByte(0) }),
      GameType: int(0),
      initialized: nbtByte(0), // Let the integrated server pick the actual spawn.
    }),
  })
  const generator = compound({
    DataVersion: int(WORLD_DATA_VERSION),
    data: compound({
      seed: long(BigInt(world.seed)),
      generate_structures: nbtByte(1),
      bonus_chest: nbtByte(0),
      dimensions: compound({
        'minecraft:overworld': noiseDimension('overworld', 'overworld', multiNoise('overworld')),
        'minecraft:the_nether': noiseDimension('the_nether', 'nether', multiNoise('nether')),
        'minecraft:the_end': noiseDimension('the_end', 'end', compound({ type: nbtString('minecraft:the_end') })),
      }),
    }),
  })
  return { level: gzipSync(writeNbt(level.value)), generator: gzipSync(writeNbt(generator.value)) }
}

async function loadSaveTag(path: string, key: string): Promise<Extract<NbtTag, { type: 10 }>> {
  const stat = await lstat(path)
  if (!stat.isFile() || await realpath(path) !== path || stat.size > 16 * 1024 * 1024) throw new Error('Unexpected save path')
  const tag = readNbt(gunzipSync(await readFile(path), { maxOutputLength: 64 * 1024 * 1024 })).root.get(key)
  if (tag?.type !== TAG.Compound) throw new Error('Missing save data')
  return tag
}

async function assertMatchingSave(path: string, world: SeedWorld): Promise<void> {
  try {
    const level = await loadSaveTag(join(path, 'level.dat'), 'Data')
    const generator = await loadSaveTag(join(path, WORLD_GEN_FILE), 'data')
    const version = level.value.get('Version')
    if (level.value.get('DataVersion')?.value !== WORLD_DATA_VERSION ||
        version?.type !== TAG.Compound || version.value.get('Name')?.value !== world.version ||
        generator.value.get('seed')?.value !== BigInt(world.seed)) {
      throw new Error('The saved version or seed does not match the request')
    }
  } catch (cause) {
    throw new LauncherError('SEED_WORLD_CONFLICT', { cause })
  }
}

/** Publish a complete new save in one operation. An existing save is only read. */
export async function prepareSeedWorld(gameDir: string, world: SeedWorld): Promise<string> {
  if (!seedWorldSchema.safeParse(world).success || world.version !== SEED_WORLD_VERSION) {
    throw new LauncherError('INVALID_INPUT')
  }
  const root = await realpath(gameDir)
  const saves = join(root, 'saves')
  await mkdir(saves, { recursive: true })
  if (await realpath(saves) !== saves) throw new LauncherError('SEED_WORLD_CONFLICT')
  const worldId = `mc-world-${world.version}-seed-${world.seed}`
  const destination = join(saves, worldId)
  if (lstatSync(destination, { throwIfNoEntry: false })) {
    await assertMatchingSave(destination, world)
    return worldId
  }

  const staging = await mkdtemp(join(root, '.seed-world-'))
  try {
    const { level, generator } = worldFiles(world)
    const generatorPath = join(staging, WORLD_GEN_FILE)
    await mkdir(dirname(generatorPath), { recursive: true })
    await writeFile(generatorPath, generator)
    await writeFile(join(staging, 'level.dat'), level)
    try {
      await rename(staging, destination)
    } catch (error) {
      // Another launch may have published the same save while we were writing.
      if (!lstatSync(destination, { throwIfNoEntry: false })) throw error
      await assertMatchingSave(destination, world)
    }
    return worldId
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
