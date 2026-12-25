import { z } from 'zod'
import type { LinkActionKind } from './linkProtocol'

/**
 * The closed list of what the MC World site may ask this launcher to do with the player's own servers. Everything is checked here,
 * whatever the site and the coordinator have already checked. There is no action with a path, a URL, a shell command or a program.
 */

export const PLAYER_RE = /^[A-Za-z0-9_]{1,16}$/
const MAX_COMMAND_BYTES = 32_767
const give = /^give (?:@[paresn](?:\[[^\]]*\])?|[A-Za-z0-9_]{1,16}) minecraft:[a-z0-9_]+(?=\[| |$)/
const summon = /^summon minecraft:[a-z0-9_]+ (?:[~^]?-?\d*\.?\d*) (?:[~^]?-?\d*\.?\d*) (?:[~^]?-?\d*\.?\d*)(?= |$)/
const seedCheck = /^execute in minecraft:overworld positioned -?[0-9]+ (?:~|-?[0-9]+) -?[0-9]+ (?:run locate structure|if biome ~ ~ ~) (?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/

/** One line made by a generator of the site: `give`, `summon`, or a check of a seed that changes nothing. */
export function isAllowedCommand(command: string): boolean {
  if (/\p{Cc}|[\u2028\u2029]/u.test(command) || new TextEncoder().encode(command).length > MAX_COMMAND_BYTES) return false
  if (seedCheck.test(command)) return true
  // A mob that carries a command block would run any command later.
  if (summon.test(command)) return !/command_block/i.test(command)
  return give.test(command)
}

const player = z.string().regex(PLAYER_RE)
const mob = z.string().regex(/^[a-z0-9_]{1,64}$/)
/** Names of the packs the site makes for a building, and of the pack of the Workshop. */
export const NAMESPACE_RE = /^[a-z0-9_]{1,64}$/
const pack = z.string().regex(NAMESPACE_RE)
/** A file prepared by the site for this account: only its hash and size, the launcher knows itself where to take it. */
const file = z.strictObject({ sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.int().min(1).max(24 * 1024 * 1024) })
/** The owner has seen that people play and agreed. */
const evenWithPlayers = z.boolean().optional()

export const linkActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('server.start') }),
  z.strictObject({ kind: z.literal('server.stop'), evenWithPlayers }),
  z.strictObject({ kind: z.literal('server.restart'), evenWithPlayers }),
  z.strictObject({ kind: z.literal('command.run'), command: z.string().min(1).refine(isAllowedCommand, 'command'), as: player.optional(), at: player.optional() }),
  z.strictObject({ kind: z.literal('mob.list') }),
  z.strictObject({ kind: z.literal('mob.install'), mob, file }),
  z.strictObject({ kind: z.literal('mob.remove'), mob }),
  z.strictObject({ kind: z.literal('mob.check'), mob }),
  z.strictObject({ kind: z.literal('mob.summon'), mob, player }),
  z.strictObject({ kind: z.literal('mob.egg'), mob, player }),
  z.strictObject({ kind: z.literal('datapack.install'), pack, file, /** Turn it on in the working server now; otherwise the next start does it. */ load: z.boolean() }),
  z.strictObject({ kind: z.literal('datapack.remove'), pack }),
  z.strictObject({ kind: z.literal('placement.report'), pack }),
  z.strictObject({ kind: z.literal('placement.control'), pack, step: z.enum(['start', 'stop', 'resume', 'cancel']), as: player.optional() }),
  z.strictObject({ kind: z.literal('pack.state'), datapack: pack }),
  z.strictObject({
    kind: z.literal('pack.set'),
    /** null takes the pack away. */
    pack: z.strictObject({
      sha256: z.string().regex(/^[a-f0-9]{64}$/), sha1: z.string().regex(/^[a-f0-9]{40}$/), required: z.boolean(),
      prompt: z.string().max(512).regex(/^\P{Cc}*$/u),
    }).nullable(),
  }),
])
export type LinkAction = z.infer<typeof linkActionSchema>
export type LinkActionOf<K extends LinkActionKind> = Extract<LinkAction, { kind: K }>
