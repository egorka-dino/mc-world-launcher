import { z } from 'zod'
import { versionIdSchema } from './versions'

/** The save layout and vanilla world preset are verified for this exact release. */
export const SEED_WORLD_VERSION = '26.3'

export const seedWorldSchema = z.strictObject({
  seed: z.string().regex(/^(?:0|-?[1-9][0-9]{0,18})$/).pipe(z.string().refine((value) => {
    const seed = BigInt(value)
    return BigInt.asIntN(64, seed) === seed
  })),
  version: versionIdSchema,
})

export type SeedWorld = z.infer<typeof seedWorldSchema>
export type SeedWorldLink = { world: SeedWorld } | { world: null }
