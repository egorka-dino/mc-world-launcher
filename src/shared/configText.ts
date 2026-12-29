import JSON5 from 'json5'
import { parse as parseJsonc } from 'jsonc-parser'
import type { ParseError } from 'jsonc-parser'
import { TomlError, parse as parseToml } from 'smol-toml'
import { isAlias, isMap, isScalar, isSeq, parseAllDocuments, parseDocument, visit } from 'yaml'
import type { YAMLMap } from 'yaml'
import { BraceError, parseBraces } from './braces'
import type { BraceEntry, BraceNode } from './braces'
import type { ConfigField, ConfigFormat } from './configs'

/**
 * Settings files as text: finds the broken line, reads a value and changes it in its place, so that the comments, the order and everything
 * else stay. A change is done only when the file, read again, differs in that value and in nothing else.
 */
export interface ConfigProblem { line: number }
export type ConfigValue = string | number | boolean | (string | number)[]
type Data = Record<string, unknown>

const lineAt = (text: string, offset: number): number => text.slice(0, offset).split('\n').length
const isData = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)

function jsonErrors(text: string): ParseError[] {
  const errors: ParseError[] = []
  parseJsonc(text, errors, { allowTrailingComma: false, disallowComments: false, allowEmptyContent: false })
  return errors
}

/** Many mods write comments and more into `.json`: such a file is held to the rules it already follows. */
export function actualFormat(format: ConfigFormat, text: string): ConfigFormat {
  return format === 'json' && jsonErrors(text).length > 0 && !checkConfig('json5', text) ? 'json5' : format
}

/** null — a program can read it. The words of the parsers are not passed on: they quote the file, and a key may be there. */
export function checkConfig(format: ConfigFormat, text: string): ConfigProblem | null {
  try {
    switch (format) {
      case 'yaml': {
        for (const document of parseAllDocuments(text, { uniqueKeys: false, logLevel: 'silent' })) {
          const [error] = 'errors' in document ? document.errors : []
          if (!error) continue
          // An open quote is noticed only at the end of the file; the place to mend is where it begins.
          let open = -1
          if (error.code === 'MISSING_CHAR' && /quote/.test(error.message)) visit(document, { Scalar: (_, { type, range }) => { if (type?.startsWith('QUOTE') && range) open = range[0] } })
          return { line: lineAt(text, open < 0 ? error.pos[0] : open) }
        }
        return null
      }
      case 'json': {
        const [error] = jsonErrors(text)
        return error ? { line: lineAt(text, error.offset) } : null
      }
      case 'json5': JSON5.parse(text); return null
      case 'toml': parseToml(text, { integersAsBigInt: 'asNeeded' }); return null
      case 'hocon': parseBraces(text, true); return null
      case 'properties': {
        const bad = /(?<!\\)(?:\\\\)*\\u(?![0-9a-f]{4})/i.exec(text.replace(/^[ \t\f]*[#!].*$/gm, (comment) => ' '.repeat(comment.length)))
        return bad ? { line: lineAt(text, bad.index) } : null
      }
    }
  } catch (e) {
    if (e instanceof TomlError) return { line: e.line }
    if (e instanceof BraceError) return { line: lineAt(text, e.offset) }
    const line = (e as { lineNumber?: unknown }).lineNumber
    return { line: typeof line === 'number' ? line : 1 }
  }
}

// --- properties ---------------------------------------------------------------------------------------------------

interface Place { path: string[]; start: number; end: number }

const unescape = (raw: string): string => raw.replace(/\\(?:\r?\n[ \t\f]*|u([0-9a-f]{4})|([^]))/gi, (_, hex: string | undefined, char: string | undefined) =>
  hex ? String.fromCharCode(parseInt(hex, 16)) : char === undefined ? '' : ({ n: '\n', t: '\t', r: '\r', f: '\f' }[char] ?? char))
/** Old mods read this format as Latin-1, so other letters are written the way every Java understands. */
const escape = (value: string): string => value.replace(/\\/g, '\\\\').replace(/^ /, '\\ ').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')
  .replace(/[^ -~]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

function properties(text: string): Place[] {
  const found: Place[] = []
  for (const match of text.matchAll(/^[ \t\f]*(?![#!\s])((?:\\[^]|[^\\\n=: \t\f])+)[ \t\f]*(?:[=:][ \t\f]*)?((?:\\[^]|[^\\\n])*)/gm)) {
    const end = match.index + match[0].length
    found.push({ path: [unescape(match[1]!)], start: end - match[2]!.length, end })
  }
  return found
}

// --- TOML ---------------------------------------------------------------------------------------------------------

/** The place of every value and of every `[table]`. The text is known to be right. */
function toml(text: string): { values: Place[]; tables: Place[] } {
  const values: Place[] = [], tables: Place[] = []
  let at = 0, table: string[] | null = []
  const string = (): void => {
    const quote = text[at]!, long = text.startsWith(quote.repeat(3), at) ? 3 : 1
    at += long
    while (at < text.length && !text.startsWith(quote.repeat(long), at)) at += quote === '"' && text[at] === '\\' ? 2 : 1
    at += long
    // `""""` — a quote right before the end belongs to the text.
    while (long === 3 && text[at] === quote) at++
  }
  const key = (): string[] => {
    const parts: string[] = []
    for (;;) {
      while (/[ \t]/.test(text[at] ?? '')) at++
      const from = at
      if (text[at] === '"' || text[at] === "'") {
        string()
        parts.push(text[from] === '"' ? (JSON.parse(text.slice(from, at)) as string) : text.slice(from + 1, at - 1))
      } else {
        while (/[\w-]/.test(text[at] ?? '')) at++
        parts.push(text.slice(from, at))
      }
      while (/[ \t]/.test(text[at] ?? '')) at++
      if (text[at] !== '.') return parts
      at++
    }
  }
  const toLineEnd = () => { while (at < text.length && text[at] !== '\n') at++ }
  while (at < text.length) {
    if (/\s/.test(text[at]!)) { at++; continue }
    if (text[at] === '#') { toLineEnd(); continue }
    if (text[at] === '[') {
      const many = text[at + 1] === '[', start = at
      at += many ? 2 : 1
      const path = key()
      // Which of the tables of a list is meant nobody can say.
      table = many || (table === null && tables.length === 0) ? null : path
      toLineEnd()
      if (!many) tables.push({ path, start, end: at })
      continue
    }
    const path = key()
    at++
    while (/[ \t]/.test(text[at] ?? '')) at++
    const start = at
    let depth = 0
    for (; at < text.length; ) {
      const char = text[at]!
      if (char === '"' || char === "'") { string(); continue }
      if (char === '#') { if (!depth) break; toLineEnd(); continue }
      if (char === '\n' && !depth) break
      if (char === '[' || char === '{') depth++
      if (char === ']' || char === '}') depth--
      at++
    }
    if (table) values.push({ path: [...table, ...path], start, end: start + text.slice(start, at).trimEnd().length })
  }
  return { values, tables }
}

// --- everything together ------------------------------------------------------------------------------------------

/** In this format a dot is a part of the name. */
const pathOf = (format: ConfigFormat, key: string): string[] => (format === 'properties' ? [key] : key.split('.'))

function dataOf(format: ConfigFormat, text: string): unknown {
  switch (format) {
    case 'yaml': return parseDocument(text, { uniqueKeys: false, logLevel: 'silent' }).toJS() ?? {}
    case 'json': return parseJsonc(text)
    case 'json5': return JSON5.parse(text)
    case 'toml': return parseToml(text, { integersAsBigInt: 'asNeeded' })
    case 'hocon': return parseBraces(text, true).value
    case 'properties': return Object.fromEntries(properties(text).map(({ path, start, end }) => [path[0]!, unescape(text.slice(start, end))]))
  }
}

function look(data: unknown, path: readonly string[]): unknown {
  for (const part of path) {
    if (!isData(data) || !Object.hasOwn(data, part)) return undefined
    data = data[part]
  }
  return data
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a instanceof Date && b instanceof Date) return String(a) === String(b)
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => same(item, b[i]))
  if (!isData(a) || !isData(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
}

/** `data` with the value there; null — something else is in the way. */
function withValue(data: unknown, path: readonly string[], value: unknown): unknown {
  const [first, ...rest] = path
  if (first === undefined) return value
  if (data !== undefined && data !== null && !isData(data)) return null
  const inner = withValue(isData(data) && Object.hasOwn(data, first) ? data[first] : undefined, rest, value)
  return inner === null ? null : { ...(data as Data | null | undefined), [first]: inner }
}

/** The values of these keys; what the file does not have is not in the answer. null — the file cannot be read. */
export function readValues(format: ConfigFormat, text: string, keys: readonly string[]): Map<string, unknown> | null {
  if (checkConfig(format, text)) return null
  try {
    const data = dataOf(format, text)
    return new Map(keys.map((key) => [key, look(data, pathOf(format, key))] as const).filter(([, value]) => value !== undefined))
  } catch {
    return null
  }
}

/** A plain word that no reader of YAML takes for something else. */
const PLAIN = /^(?!(?:y|n|yes|no|on|off|true|false|null)$)[a-z_][\w./-]*$/i
function yamlScalar(value: string | number | boolean, like: string): string {
  if (typeof value !== 'string') return String(value)
  if (like.startsWith("'") && !/[^ -~\u00a0-\uffff]/.test(value)) return `'${value.replace(/'/g, "''")}'`
  return like && !like.startsWith('"') && PLAIN.test(value) ? value : JSON.stringify(value)
}
/** `1.0` stays a number with a point: some programs tell them apart. */
const scalar = (value: string | number | boolean, float: boolean): string => {
  const text = JSON.stringify(value)
  return float && typeof value === 'number' && /^-?\d+$/.test(text) ? `${text}.0` : text
}

const columnOf = (text: string, at: number): number => at - (text.lastIndexOf('\n', at - 1) + 1)
const indentOf = (text: string, at: number): string => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1, at))![0]
const splice = (text: string, start: number, end: number, by: string): string => text.slice(0, start) + by + text.slice(end)
const lineEnd = (text: string, at: number): number => { const end = text.indexOf('\n', at); return end < 0 ? text.length : end }
/** One more line after the one that ends at `at`. */
const addLine = (text: string, at: number, line: string): string => splice(text, at, at, `${at > 0 && (at < text.length || text[at - 1] !== '\n') ? '\n' : ''}${line}${at === text.length ? '\n' : ''}`)

function placeInYaml(text: string, path: readonly string[]): { start: number; end: number; flow: boolean; list: boolean } | null {
  const node = parseDocument(text, { uniqueKeys: false, logLevel: 'silent' }).getIn(path, true)
  if (!(isScalar(node) || isSeq(node)) || !node.range) return null
  return { start: node.range[0], end: node.range[1], flow: isSeq(node) && node.flow === true, list: isSeq(node) }
}

function setInYaml(text: string, path: readonly string[], value: ConfigValue, float: boolean): string | null {
  const one = (item: string | number | boolean, like = '"') => (typeof item === 'number' ? scalar(item, float) : yamlScalar(item, like))
  const flow = (list: (string | number)[]) => `[${list.map((item) => one(item)).join(', ')}]`
  const place = placeInYaml(text, path)
  if (place) {
    const was = text.slice(place.start, place.end)
    if (place.list && /(?:^|\s)#/.test(was)) return null
    const block = Array.isArray(value) && place.list && !place.flow && value.length > 0
    const next = block ? value.map((item) => `- ${one(item)}`).join(`\n${' '.repeat(columnOf(text, place.start))}`) : Array.isArray(value) ? flow(value) : one(value, /^[|>]/.test(was) ? '"' : was)
    return splice(text, place.start, place.end, `${text[place.start - 1] === ':' ? ' ' : ''}${next}${was.endsWith('\n') ? '\n' : ''}`)
  }
  const document = parseDocument(text, { uniqueKeys: false, logLevel: 'silent' })
  const line = (rest: readonly string[], indent: string): string => rest.map((part, i) => `${indent}${'  '.repeat(i)}${yamlScalar(part, 'x')}:`).join('\n') + ` ${Array.isArray(value) ? flow(value) : one(value)}`
  let map: YAMLMap | null = null, depth = 0
  for (let node: unknown = document.contents; isMap(node); node = node.get(path[depth++]!, true)) {
    map = node
    if (depth >= path.length) return null
  }
  if (!map) return document.contents === null ? addLine(text, text.trimEnd() ? text.trimEnd().length : 0, line(path, '')) : null
  const rest = path.slice(depth - 1), last = map.items.at(-1), first = map.items[0]
  const start = (first?.key as { range?: [number, number, number] } | undefined)?.range?.[0]
  if (map.flow || !last || start === undefined) return null
  const holder = map.items.find((pair) => (pair.key as { value?: unknown } | null)?.value === rest[0])
  const end = (node: unknown): number => {
    if (isAlias(node) || isScalar(node) || isMap(node) || isSeq(node)) return node.range?.[1] ?? start
    return start
  }
  const indent = ' '.repeat(columnOf(text, start))
  // `limits:` with nothing after it.
  if (holder) return rest.length > 1 && isScalar(holder.value) && holder.value.value === null ? addLine(text, lineEnd(text, end(holder.key)), line(rest.slice(1), `${indent}  `)) : null
  const at = Math.max(end(last.key), last.value ? end(last.value) : 0)
  return addLine(text, lineEnd(text, text[at - 1] === '\n' ? at - 1 : at), line(rest, indent))
}

/** The last word about this key wins. */
function placeInBraces(root: BraceNode, path: readonly string[]): BraceNode | null {
  let found: BraceNode | null = null
  for (const entry of root.entries ?? []) {
    if (entry.path.length > path.length || entry.path.some((part, i) => part !== path[i])) continue
    const rest = path.slice(entry.path.length)
    found = (rest.length ? placeInBraces(entry.node, rest) : entry.node) ?? found
  }
  return found
}

function setInBraces(text: string, hocon: boolean, path: readonly string[], value: ConfigValue, float: boolean): string | null {
  const root = parseBraces(text, hocon), place = placeInBraces(root, path)
  const list = (items: (string | number)[], node?: BraceNode) => {
    const parts = items.map((item) => scalar(item, float))
    if (!node || !text.slice(node.start, node.end).includes('\n') || !parts.length) return `[${parts.join(', ')}]`
    const outer = indentOf(text, node.start), inner = node.items?.[0] ? indentOf(text, node.items[0].start) : `${outer}  `
    return `[\n${parts.map((part) => inner + part).join(',\n')}\n${outer}]`
  }
  if (place) {
    if (place.entries || (place.items && root.comments.some((at) => at > place.start && at < place.end))) return null
    return splice(text, place.start, place.end, Array.isArray(value) ? list(value, place) : scalar(value, float))
  }
  let node: BraceNode = root, rest = path
  for (;;) {
    const next = node.entries?.findLast((entry: BraceEntry) => entry.node.entries && entry.path.length < rest.length && entry.path.every((part, i) => part === rest[i]))
    if (!next) break
    node = next.node
    rest = rest.slice(next.path.length)
  }
  if (!node.entries) return null
  const name = (part: string) => (hocon && /^[\w-]+$/.test(part) ? part : JSON.stringify(part)), made = Array.isArray(value) ? list(value) : scalar(value, float)
  const member = hocon ? `${rest.map(name).join('.')} = ${made}` : `${rest.map(name).join(': { ')}: ${made}${' }'.repeat(rest.length - 1)}`
  const last = node.entries.at(-1)
  if (!last) return node.braced ? (root.comments.some((at) => at > node.start && at < node.end) ? null : splice(text, node.start, node.end, `{ ${member} }`)) : addLine(text, text.length, member)
  const at = last.node.end, end = lineEnd(text, at), tail = /^\s*(,?)\s*(?:(?:\/\/|#).*|\/\*(?:(?!\*\/).)*\*\/\s*)?$/.exec(text.slice(at, end))
  if (!tail) return splice(text, at, at, `, ${member}`)
  const comma = hocon || tail[1] ? '' : ','
  return splice(text, at, end, `${comma}${text.slice(at, end)}${`\n${indentOf(text, last.start)}`}${member}`)
}

function setInToml(text: string, path: readonly string[], value: ConfigValue, float: boolean): string | null {
  const { values, tables } = toml(text), same = (place: Place, parts: readonly string[]) => place.path.length === parts.length && place.path.every((part, i) => part === parts[i])
  const made = (like = '') => {
    const point = float || /^[+-]?[\d_]+(?:\.|e)/i.test(like)
    return Array.isArray(value) ? `[${value.map((item) => scalar(item, false)).join(', ')}]` : scalar(value, point)
  }
  const place = values.find((one) => same(one, path))
  if (place) {
    const was = text.slice(place.start, place.end)
    if (was.startsWith('{') || (was.startsWith('[') && /\n[^\n]*#/.test(was))) return null
    return splice(text, place.start, place.end, made(was))
  }
  const name = (part: string) => (/^[\w-]+$/.test(part) ? part : JSON.stringify(part))
  const home = path.slice(0, -1), line = `${name(path.at(-1)!)} = ${made()}`
  const table = tables.find((one) => same(one, home))
  const beside = values.filter((one) => same({ ...one, path: one.path.slice(0, -1) }, home) && (!table || one.start > table.start)).at(-1)
  if (beside && (table || !home.length)) return addLine(text, lineEnd(text, beside.end), line)
  if (table) return addLine(text, table.end, line)
  // Before the first table: after it the line would belong there.
  if (!home.length) return tables[0] ? splice(text, tables[0].start, tables[0].start, `${line}\n`) : addLine(text, text.length, line)
  return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}\n[${home.map(name).join('.')}]\n${line}\n`
}

/** The text with another value of this field; null — it can only be changed by hand. */
export function setValue(format: ConfigFormat, text: string, field: Pick<ConfigField, 'key' | 'type'>, value: ConfigValue): string | null {
  if (checkConfig(format, text)) return null
  try {
    const path = pathOf(format, field.key), before = dataOf(format, text), flat = format === 'properties'
    // A whole section is not a value.
    if (isData(look(before, path))) return null
    const wanted = flat ? (Array.isArray(value) ? value.join(',') : String(value)) : value
    let after: string | null
    if (flat) {
      const place = properties(text).findLast((one) => one.path[0] === path[0])
      after = place ? splice(text, place.start, place.end, escape(String(wanted))) : addLine(text, text.length, `${escape(field.key).replace(/[ =:]/g, '\\$&')}=${escape(String(wanted))}`)
    } else if (format === 'yaml') after = setInYaml(text, path, value, false)
    else if (format === 'toml') after = setInToml(text, path, value, field.type === 'number')
    else after = setInBraces(text, format === 'hocon', path, value, false)
    if (after === null || checkConfig(format, after)) return null
    const expected = withValue(before, path, wanted)
    return expected !== null && same(dataOf(format, after), expected) ? after : null
  } catch {
    return null
  }
}

/** Where the values of these keys are written, to hide them on the screen. */
export function valuePlaces(format: ConfigFormat, text: string, keys: readonly string[]): { start: number; end: number }[] {
  if (!keys.length) return []
  try {
    if (checkConfig(format, text)) throw new Error()
    const places = format === 'properties' ? properties(text) : format === 'toml' ? toml(text).values : []
    const root = format === 'json' || format === 'json5' || format === 'hocon' ? parseBraces(text, format === 'hocon') : null
    return keys.flatMap((key) => {
      const path = pathOf(format, key)
      const found = format === 'yaml' ? [placeInYaml(text, path)] : root ? [placeInBraces(root, path)] : places.filter((one) => one.path.join('\0') === path.join('\0'))
      return found.flatMap((one) => (one && one.end > one.start ? [{ start: one.start, end: one.end }] : []))
    })
  } catch {
    // While the text is broken nobody knows where they are: the lines that look so are hidden whole.
    return keys.flatMap((key) => {
      const name = key.split('.').at(-1)!.replace(/[^\w-]/g, '\\$&')
      return [...text.matchAll(new RegExp(`(?<=^[ \\t]*["']?(?:[\\w.-]+\\.)?${name}["']?[ \\t]*[:=][ \\t]*)\\S.*$`, 'gm'))].map((match) => ({ start: match.index, end: match.index + match[0].length }))
    })
  }
}
