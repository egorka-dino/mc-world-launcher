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

/** Where an item or a mob keeps the data of a block, a creature or a click: the generators of the site never fill these. */
const CARRIERS = /^(?:minecraft:)?(?:entity_data|block_entity_data|bucket_entity_data|blockentitytag|entitytag|click_event|clickevent)$/i
const NAMED: Record<string, string> = { n: '\n', t: '\t', b: '\b', f: '\f', r: '\r', s: ' ', '\\': '\\', '"': '"', "'": "'" }

/** The strings of a command as Minecraft will read them, with their escapes undone; null when one of them is written in an unknown way. */
function strings(command: string): { text: string; key: boolean }[] | null {
  const found: { text: string; key: boolean }[] = []
  for (let at = 0; at < command.length; at++) {
    const quote = command[at]
    if (quote !== '"' && quote !== "'") continue
    let text = ''
    for (at++; command[at] !== quote; at++) {
      if (at >= command.length) return null
      if (command[at] !== '\\') { text += command[at]; continue }
      const kind = command[++at] ?? '', length = { x: 2, u: 4, U: 8 }[kind]
      if (length === undefined) {
        if (!(kind in NAMED)) return null
        text += NAMED[kind]
        continue
      }
      const code = command.slice(at + 1, at + 1 + length)
      if (code.length !== length || !/^[0-9a-f]+$/i.test(code) || parseInt(code, 16) > 0x10ffff) return null
      text += String.fromCodePoint(parseInt(code, 16))
      at += length
    }
    found.push({ text, key: /^\s*[:=]/.test(command.slice(at + 1, at + 20)) })
  }
  return found
}

/**
 * Nothing that runs a command later: a command block or its minecart, inside another creature too, or a text to click. A plain
 * `command_block` in the hand of a player is allowed: it is empty, and only an operator can place it and write a command there. Nobody
 * becomes an operator from here: the rights are given only in the launcher (FriendsService.setOperator).
 */
function carriesCommand(command: string, creature: boolean): boolean {
  const said = strings(command)
  if (!said) return true
  const bare = command.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
  const words = [...(bare.match(/[\w.:-]+/g) ?? []).flatMap((word) => [word, ...word.split(':')]), ...said.filter(({ key }) => key).map(({ text }) => text)]
  // A name may hold any words, but not a whole text with a command inside it.
  if (words.some((word) => CARRIERS.test(word)) || said.some(({ text }) => /run_command/i.test(text)) || /run_command/i.test(bare)) return true
  return creature && (/command_block/i.test(bare) || said.some(({ text }) => /command_block/i.test(text)))
}

/** One line made by a generator of the site: `give`, `summon`, or a check of a seed that changes nothing. */
export function isAllowedCommand(command: string): boolean {
  if (/\p{Cc}|[\u2028\u2029]/u.test(command) || new TextEncoder().encode(command).length > MAX_COMMAND_BYTES) return false
  if (seedCheck.test(command)) return true
  if (summon.test(command)) return !carriesCommand(command, true)
  return give.test(command) && !carriesCommand(command, false)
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
  z.strictObject({
    kind: z.literal('mobs.enable'), evenWithPlayers,
    /** The state in which the site has promised to leave the server. */
    then: z.enum(['running', 'stopped']),
  }),
  z.strictObject({ kind: z.literal('mobs.status') }),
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
