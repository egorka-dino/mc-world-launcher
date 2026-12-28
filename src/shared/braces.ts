import JSON5 from 'json5'

/**
 * Reads JSON, JSON5 and HOCON (https://github.com/lightbend/config/blob/main/HOCON.md) with the place of every value. HOCON is checked here
 * too: `include` and `${…}` are only noticed, never followed. JSON and JSON5 are checked by their own parsers before.
 */
export class BraceError extends Error {
  constructor(readonly offset: number) { super('cannot be read') }
}
export interface BraceEntry { path: string[]; start: number; node: BraceNode }
export interface BraceNode {
  start: number
  end: number
  value: unknown
  /** Of an object. */
  entries?: BraceEntry[]
  /** Of a list. */
  items?: BraceNode[]
  braced?: boolean
}
type Data = Record<string, unknown>

const MAX_DEPTH = 100
const RESERVED = /[$"{}[\]:=,+#`^?!@*&\\]/
const isData = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Later words about the same object add to the earlier ones. */
function put(data: Data, path: readonly string[], value: unknown, merge: boolean): void {
  const [first, ...rest] = path as [string, ...string[]]
  const old = Object.hasOwn(data, first) ? data[first] : undefined
  let next = value
  if (rest.length) {
    next = isData(old) ? old : {}
    put(next as Data, rest, value, merge)
  } else if (merge && isData(old) && isData(value)) {
    for (const [key, inner] of Object.entries(value)) put(old, [key], inner, true)
    next = old
  }
  Object.defineProperty(data, first, { value: next, enumerable: true, configurable: true, writable: true })
}

export function parseBraces(text: string, hocon: boolean): BraceNode & { comments: number[] } {
  let at = 0, depth = 0
  const comments: number[] = []
  const fail = (offset = at): never => { throw new BraceError(Math.min(offset, text.length)) }

  /** Returns whether there was the end of a line. */
  function space(lines = true): boolean {
    let line = false
    for (; at < text.length; ) {
      const char = text[at]!
      if (char === '\n' ? lines : /[\s\uFEFF]/.test(char)) {
        line ||= char === '\n'
        at++
      } else if (text.startsWith('//', at) || (hocon && char === '#')) {
        comments.push(at)
        while (at < text.length && text[at] !== '\n') at++
      } else if (!hocon && text.startsWith('/*', at)) {
        comments.push(at)
        const end = text.indexOf('*/', at + 2)
        if (end < 0) fail()
        at = end + 2
      } else break
    }
    return line
  }

  function quoted(): string {
    const start = at, quote = text[at]!
    if (hocon && text.startsWith('"""', at)) {
      const end = text.indexOf('"""', at + 3)
      if (end < 0) fail(start)
      at = end + 3
      while (text[at] === '"') at++
      return text.slice(start + 3, at - 3)
    }
    for (at++; text[at] !== quote; at++) {
      if (at >= text.length || (hocon && text[at] === '\n')) fail(start)
      if (text[at] === '\\') at++
    }
    at++
    try {
      return (hocon ? JSON : JSON5).parse(text.slice(start, at).replace(/\t/g, '\\t')) as string
    } catch {
      return fail(start)
    }
  }

  function key(): string[] {
    const start = at
    if (!hocon) {
      if (text[at] === '"' || text[at] === "'") return [quoted()]
      while (at < text.length && !/[\s:]/.test(text[at]!)) at++
      return [text.slice(start, at)]
    }
    const path: string[] = []
    let part = '', some = false
    for (; at < text.length; ) {
      const char = text[at]!
      if (char === '"') { part += quoted(); some = true }
      else if (char === '.') {
        if (!some) fail()
        path.push(part.trim())
        part = ''
        some = false
        at++
      } else if (char === '\n' || RESERVED.test(char) || text.startsWith('//', at)) break
      else {
        part += char
        some ||= char !== ' '
        at++
      }
    }
    if (!some) fail(start)
    return [...path, part.trim()]
  }

  function object(braced: boolean): BraceNode {
    const start = at, entries: BraceEntry[] = [], value: Data = {}
    if (braced) at++
    for (let separated = true; ; ) {
      separated = space() || separated
      if (text[at] === ',') {
        if (!entries.length) fail()
        at++
        space()
        if (hocon && text[at] === ',') fail()
        separated = true
      }
      if (at >= text.length) {
        if (braced) fail(start)
        break
      }
      if (text[at] === '}') {
        if (!braced) fail()
        at++
        break
      }
      if (!separated) fail()
      separated = false
      const from = at
      if (hocon && /^include\s+(?:"|required\(|file\(|url\(|classpath\()/.test(text.slice(at, at + 40))) {
        while (at < text.length && text[at] !== '\n') at++
        continue
      }
      const path = key()
      space(false)
      const sign = hocon ? /^(?:\+=|[:=])/.exec(text.slice(at, at + 2))?.[0] : text[at] === ':' ? ':' : undefined
      if (sign) at += sign.length
      else if (!hocon || text[at] !== '{') fail(from)
      space()
      if (at >= text.length) fail(from)
      const node = any()
      entries.push({ path, start: from, node })
      const old = sign === '+=' ? path.reduce<unknown>((inner, part) => (isData(inner) ? inner[part] : undefined), value) : undefined
      put(value, path, sign === '+=' ? [...(Array.isArray(old) ? old : []), node.value] : node.value, hocon)
    }
    return { start, end: at, value, entries, braced }
  }

  function list(): BraceNode {
    const start = at, items: BraceNode[] = []
    at++
    for (let separated = true; ; ) {
      separated = space() || separated
      if (text[at] === ',') {
        if (!items.length) fail()
        at++
        space()
        if (hocon && text[at] === ',') fail()
        separated = true
      }
      if (at >= text.length) fail(start)
      if (text[at] === ']') { at++; break }
      if (!separated) fail()
      separated = false
      items.push(any())
    }
    return { start, end: at, value: items.map((item) => item.value), items }
  }

  function bare(): BraceNode {
    const start = at
    if (hocon && text.startsWith('${', at)) {
      while (at < text.length && text[at] !== '}' && text[at] !== '\n') at++
      if (text[at] !== '}') fail(start)
      at++
      return { start, end: at, value: text.slice(start, at) }
    }
    if (text[at] === '"' || (!hocon && text[at] === "'")) {
      const value = quoted()
      return { start, end: at, value }
    }
    while (at < text.length && text[at] !== '\n' && !(hocon ? RESERVED : /[\s,\]}]/).test(text[at]!) && !text.startsWith('//', at) && (hocon || !text.startsWith('/*', at))) at++
    const end = start + text.slice(start, at).trimEnd().length, raw = text.slice(start, end)
    if (!raw) fail(start)
    if (!hocon) return { start, end, value: JSON5.parse(raw) as unknown }
    return { start, end, value: /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?)$/i.test(raw) && raw === raw.toLowerCase() ? JSON.parse(raw) as unknown : raw }
  }

  function any(): BraceNode {
    if (++depth > MAX_DEPTH) fail()
    const one = (): BraceNode => (text[at] === '{' ? object(true) : text[at] === '[' ? list() : bare())
    let node = one()
    // In HOCON the values on one line make one value.
    while (hocon) {
      const before = at
      while (text[at] === ' ' || text[at] === '\t' || text[at] === '\r') at++
      if (at >= text.length || /[\n,\]}#]/.test(text[at]!) || text.startsWith('//', at)) { at = before; break }
      const next = one(), { start } = node
      if (node.entries && next.entries) {
        const value = { ...(node.value as Data) }
        for (const [name, inner] of Object.entries(next.value as Data)) put(value, [name], inner, true)
        // Two objects in one place are not changed by the form.
        node = { start, end: next.end, value }
      } else if (Array.isArray(node.value) && Array.isArray(next.value)) node = { start, end: next.end, value: [...(node.value as unknown[]), ...(next.value as unknown[])] }
      else if (node.entries || next.entries || node.items || next.items) {
        // `${base} { … }` and `${base} [ … ]` depend on another file.
        if (!/\$\{/.test(text.slice(start, next.end))) fail(next.start)
        node = { start, end: next.end, value: text.slice(start, next.end) }
      } else node = { start, end: next.end, value: `${String(node.value)}${text.slice(node.end, next.start)}${String(next.value)}` }
    }
    depth--
    return node
  }

  space()
  let root: BraceNode
  if (text[at] === '{') root = object(true)
  else if (text[at] === '[') root = list()
  else if (hocon) root = object(false)
  else root = any()
  space()
  if (at < text.length) fail()
  return { ...root, comments }
}
