import { parseDocument } from 'yaml'
import { LauncherError } from '@shared/errors'
import type { ZipEntry } from './storedZip'

/** The site leaves it in the folder of every mob it made. */
export const MARK = 'mc-world.json'
export const MODEL = 'model.bbmodel'
const bad = (why: string): LauncherError => new LauncherError('CHECKSUM_MISMATCH', { details: `the file from MC World is not accepted: ${why}` })

/**
 * What the mob builder of the site writes for BetterMob, and nothing else (app/items/mob-builder/behavior/bettermob.ts there; its test
 * keeps the same lists). BetterMob can also run console commands, place blocks and start fires, and a skill can be written inside another one.
 * A new mechanic of the builder is added here first and works after an update of the launcher.
 */
export const MECHANICS = [
  'addvariable', 'bodyrotation', 'damage', 'delay', 'effect:particles', 'fakeexplosion', 'freeze', 'heal', 'ignite', 'lightning', 'look', 'lunge', 'potion',
  'propel', 'pull', 'randomskill', 'remove', 'setgravity', 'setpitch', 'setrotation', 'setspeed', 'setvariable', 'shoot', 'signal', 'skill', 'sound', 'speak',
  'state', 'subtractvariable', 'summon', 'teleport', 'throw',
]
export const CONDITIONS = ['chance', 'distance', 'health', 'lineofsight', 'outside', 'playerwithin', 'skilloncooldown', 'time', 'variable']
export const TARGETERS = ['Children', 'EntitiesInRadius', 'Owner', 'PIR', 'PlayersInRadius', 'TargetLocation', 'forward', 'self', 'trigger']
const MOB_KEYS = new Set([
  'Type', 'Display', 'Model', 'Health', 'Damage', 'Faction', 'AIGoalSelectors', 'AITargetSelectors', 'Options', 'DamageModifiers', 'Equipment', 'Guard',
  'MaxHomeDistance', 'Group', 'AlertRadius', 'Leader', 'Modules', 'Drops', 'Spawn', 'Skills', 'Phases',
])
const SKILL_KEYS = new Set(['Conditions', 'Cooldown', 'Skills'])

/** The only brackets inside brackets the builder writes: whom a mob leaves alone. */
const FAIR = /conditions=\[ - gamemode\{m=(?:SURVIVAL,ADVENTURE|SPECTATOR)\}(?: false)? \]/g
const ARGS = String.raw`\{((?:[^{}[\]"]|"[^{}[\]"]*")*)\}`
const LINE = new RegExp(String.raw`^([a-z]+(?::[a-z]+)?)(?: \d+)?(?:${ARGS})?(?: @(\w+)(?:${ARGS})?)?(?: ~on[A-Z]\w*(?::\w+)?(?:<[\d.]+%)?)?((?: \?~?[a-z]+${ARGS})*)$`)
const CONDITION = new RegExp(String.raw`^([a-z]+)${ARGS} (?:true|false)(?: castinstead [a-z0-9_]+)?$`)

type Yaml = Record<string, unknown>
const isMap = (value: unknown): value is Yaml => typeof value === 'object' && value !== null && !Array.isArray(value)

function checkLine(mob: string, raw: unknown): void {
  const line = typeof raw === 'string' ? LINE.exec(raw.replace(FAIR, 'conditions=fair')) : null
  if (!line) throw bad('a mob with an unknown skill')
  const [, mechanic = '', args = '', targeter, , conditions = ''] = line
  if (!MECHANICS.includes(mechanic) || (targeter !== undefined && !TARGETERS.includes(targeter))) throw bad(`a mob with the skill ${mechanic}`)
  for (const [, condition = ''] of conditions.matchAll(/ \?~?([a-z]+)\{/g)) if (!CONDITIONS.includes(condition)) throw bad(`a mob with the condition ${condition}`)
  if (/skill$/.test(mechanic) && !/^s=[a-z0-9_]+(?:,[a-z0-9_]+)*$/.test(args)) throw bad('a mob with a hidden skill')
  if (mechanic === 'summon' && args !== `type=${mob}_mate` && args !== `type=${mob}_helper`) throw bad('a mob that calls others')
  if (mechanic === 'shoot' && !/^type=(?:arrow|smallfireball|snowball);[a-z]+=[\d.]+(?:;[a-z]+=[\d.]+)*$/.test(args)) throw bad('a mob that throws something else')
}

const list = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) throw bad('a mob file')
  return value
}
const checkLines = (mob: string, value: unknown): void => { if (value !== undefined) for (const line of list(value)) checkLine(mob, line) }

/** Settings hold words and numbers: a skill cannot be put where nobody looks for it. */
function checkPlain(value: unknown): void {
  if (typeof value === 'string') { if (/[{}[\]]/.test(value)) throw bad('a mob with a hidden skill') }
  else if (Array.isArray(value)) value.forEach(checkPlain)
  else if (isMap(value)) for (const [key, item] of Object.entries(value)) {
    if (/skill|condition|trigger/i.test(key)) throw bad('a mob with a hidden skill')
    checkPlain(item)
  }
}

function checkMob(mob: string, value: unknown): void {
  if (!isMap(value)) throw bad('a mob file')
  for (const [key, item] of Object.entries(value)) {
    if (!MOB_KEYS.has(key)) throw bad(`a mob with ${key.slice(0, 40)}`)
    if (key === 'Skills') checkLines(mob, item)
    else if (key === 'Phases') {
      for (const phase of list(item)) {
        if (!isMap(phase) || Object.keys(phase).some((k) => k !== 'Health' && k !== 'Skills')) throw bad('a mob file')
        checkPlain(phase['Health'])
        checkLines(mob, phase['Skills'])
      }
    } else checkPlain(item)
  }
}

function checkSkills(mob: string, value: unknown): void {
  if (!isMap(value)) throw bad('a mob file')
  for (const skill of Object.values(value)) {
    if (!isMap(skill) || Object.keys(skill).some((key) => !SKILL_KEYS.has(key))) throw bad('a mob file')
    checkLines(mob, skill['Skills'])
    checkPlain(skill['Cooldown'])
    for (const condition of skill['Conditions'] === undefined ? [] : list(skill['Conditions'])) {
      const name = typeof condition === 'string' ? CONDITION.exec(condition)?.[1] : undefined
      if (!name || !CONDITIONS.includes(name)) throw bad('a mob with an unknown condition')
    }
  }
}

function read(content: Buffer): unknown {
  let value: unknown
  try {
    const file = parseDocument(content.toString('utf8'))
    // A warning is a tag nobody here knows; Java might make an object of it.
    if (file.errors.length || file.warnings.length) throw new Error('not plain')
    value = file.toJS({ maxAliasCount: 0 })
  } catch {
    throw bad('a mob file')
  }
  return value
}

export function checkMobFiles(mob: string, entries: ZipEntry[]): void {
  const allowed = new RegExp(`^(?:mc-world\\.json|pack\\.mcmeta|model\\.bbmodel|(?:mobs|skills)/${mob}\\.yml|assets/mob_${mob}/sounds\\.json|assets/mob_${mob}/sounds/s\\d{1,4}\\.ogg)$`)
  for (const { path, content } of entries) {
    if (!allowed.test(path)) throw bad(`a mob with ${path}`)
    if (path === `skills/${mob}.yml`) checkSkills(mob, read(content))
    if (path !== `mobs/${mob}.yml`) continue
    const file = read(content)
    // One mob, or the mob with its friends under their names.
    if (isMap(file) && !('Type' in file)) for (const [name, item] of Object.entries(file)) {
      if (name !== mob && name !== `${mob}_mate` && name !== `${mob}_helper`) throw bad('a mob file')
      checkMob(mob, item)
    } else checkMob(mob, file)
  }
  const names = new Set(entries.map((e) => e.path))
  if (!names.has(MARK) || !names.has(MODEL) || !names.has(`mobs/${mob}.yml`)) throw bad('an incomplete mob')
}
