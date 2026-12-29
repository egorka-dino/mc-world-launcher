import type { GameRange } from '@shared/mods'
import type { JarInfo } from './jarInfo'

/** `wild` — `26.3.x`: the parts before the `x`. `pre` — what stands after the dash, also an empty one. */
interface Version { parts: number[]; wild: boolean; pre: string | null }

const VERSION = /^(\d+(?:\.\d+)*)((?:\.[xX*])*)(?:-([^+]*))?(?:\+.*)?$/, PRE = /^(?:[-0-9A-Za-z]+(?:\.[-0-9A-Za-z]+)*)?$/, NUMBER = /^(?:0|[1-9]\d*)$/

/** As Fabric Loader reads a version (SemanticVersionImpl); null — for it that is only a text. */
function parse(text: string): Version | null {
  const m = VERSION.exec(text)
  if (!m) return null
  const parts = m[1]!.split('.').map(Number), wild = m[2] !== '', pre = m[3] ?? null
  if (parts.some((part) => part > 0x7fffffff) || (pre !== null && (wild || !PRE.test(pre)))) return null
  return { parts, wild, pre }
}

function comparePre(a: string, b: string): number {
  const left = a.split('.').filter(Boolean), right = b.split('.').filter(Boolean)
  for (const [i, one] of left.entries()) {
    const other = right[i]
    if (other === undefined) return 1
    const digits = [NUMBER.test(one), NUMBER.test(other)]
    if (digits[0] !== digits[1]) return digits[0] ? -1 : 1
    if (digits[0] && one.length !== other.length) return one.length - other.length
    if (one !== other) return one < other ? -1 : 1
  }
  return left.length - right.length
}

function compare(a: Version, b: Version): number {
  for (let i = 0; i < Math.max(a.parts.length, b.parts.length); i++) {
    const order = (a.parts[i] ?? 0) - (b.parts[i] ?? 0)
    if (order) return order
  }
  if (a.pre === null || b.pre === null) return Number(a.pre === null) - Number(b.pre === null)
  return comparePre(a.pre, b.pre)
}

type Operator = '>=' | '<=' | '>' | '<' | '=' | '~' | '^'
interface Rule { operator: Operator; version: Version }

/** One text of a range as rules that all have to hold; an empty list — any version; null — Fabric or this code does not understand it. */
function rules(range: string): Rule[] | null {
  const all: Rule[] = []
  for (const part of range.split(/\s+/)) {
    if (!part || part === '*') continue
    const m = /^(>=|<=|>|<|=|~|\^)?(.+)$/.exec(part), version = m && parse(m[2]!), operator = m?.[1] as Operator | undefined
    if (!version) return null
    if (!version.wild) { all.push({ operator: operator ?? '=', version }); continue }
    if (operator && operator !== '=') return null
    // `26.x` and `26.3.x` begin before the first snapshot.
    const { parts } = version, from: Version = { parts, wild: false, pre: '' }
    if (parts.length < 3) all.push({ operator: parts.length === 1 ? '^' : '~', version: from })
    else all.push({ operator: '>=', version: from }, { operator: '<', version: { ...from, parts: [...parts.slice(0, -1), parts.at(-1)! + 1] } })
  }
  return all
}

function holds(own: Version, { operator, version }: Rule): boolean {
  const order = compare(own, version), same = (part: number) => (own.parts[part] ?? 0) === (version.parts[part] ?? 0)
  switch (operator) {
    case '>=': return order >= 0
    case '<=': return order <= 0
    case '>': return order > 0
    case '<': return order < 0
    case '=': return order === 0
    case '~': return order >= 0 && same(0) && same(1)
    case '^': return order >= 0 && same(0)
  }
}

/** Which of two versions of a mod is later: above 0 — the first; null — it cannot be told. */
export function laterOf(a: string, b: string): number | null {
  const [one, other] = [parse(a), parse(b)]
  return one && other && !one.wild && !other.wild ? compare(one, other) : null
}

/** Whether Fabric takes `version` where any of `ranges` is asked for; null — it cannot be told for certain. */
export function suits(version: string, ranges: readonly string[] | undefined): boolean | null {
  const own = parse(version)
  if (!own || own.wild || !ranges?.length) return null
  const answers = ranges.map((range) => {
    const all = rules(range)
    return all && all.every((rule) => holds(own, rule))
  })
  return answers.includes(true) ? true : answers.includes(null) ? null : false
}

/** The mod itself says that it does not work with this Minecraft, so Fabric would not let the game or the server start. Only when it is certain. */
export const wrongGame = (info: JarInfo, game: string): boolean =>
  suits(game, info.ranges['minecraft']) === false || suits(game, info.breaks['minecraft']) === true

/** A plugin made for a later Paper is not loaded; one for an earlier Paper is. */
export function tooNew(info: JarInfo, game: string): boolean {
  const api = info.api === null ? null : parse(info.api), own = parse(game)
  return api !== null && own !== null && !api.wild && api.pre === null && compare(api, own) > 0
}

const name = ({ parts }: Version): string => (parts.length > 2 && parts.slice(2).every((part) => part === 0) ? parts.slice(0, 2) : parts).join('.')
const next = ({ parts }: Version, at: 0 | 1): Version => ({ parts: at ? [parts[0]!, (parts[1] ?? 0) + 1] : [parts[0]! + 1], wild: false, pre: '' })

/** For which versions of Minecraft something is, to be shown to a player. Empty when there is no short way to say it. */
export function gamesOf(ranges: readonly string[] | undefined): GameRange[] {
  const found = new Map<string, GameRange>()
  for (const range of ranges ?? []) {
    let from: Version | null = null, to: Version | null = null, before: Version | null = null
    const all = rules(range)
    if (!all?.length) return []
    for (const { operator, version } of all) {
      if (operator === '>') return []
      if (operator !== '<' && operator !== '<=' && (!from || compare(version, from) > 0)) from = version
      if ((operator === '=' || operator === '<=') && (!to || compare(version, to) < 0)) to = version
      const end = operator === '<' ? version : operator === '~' ? next(version, 1) : operator === '^' ? next(version, 0) : null
      if (end && (!before || compare(end, before) < 0)) before = end
    }
    // `>=26.3 <26.4` is what everybody calls 26.3.
    const whole = from && before && !to && name(from).split('.').length === 2 && name(before) === name(next(from, 1))
    const games: GameRange = whole ? { from: name(from!), to: name(from!) } : { from: from && name(from), to: to && name(to), ...(before && !to ? { before: name(before) } : {}) }
    found.set(JSON.stringify(games), games)
  }
  return [...found.values()]
}
