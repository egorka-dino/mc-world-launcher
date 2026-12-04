/**
 * Minimal uncompressed NBT (Minecraft's Named Binary Tag) reader and writer, enough to edit `servers.dat` without losing
 * anything: every tag type is read and written back as it was, including keys this launcher does not know (`icon`,
 * `acceptTextures`, `hidden`, and whatever later game versions add). Strings use Java's modified UTF-8.
 *
 * No dependency on purpose: servers.dat is ~30 lines of format, and a library would be a new runtime dependency for it.
 */

export const TAG = {
  End: 0,
  Byte: 1,
  Short: 2,
  Int: 3,
  Long: 4,
  Float: 5,
  Double: 6,
  ByteArray: 7,
  String: 8,
  List: 9,
  Compound: 10,
  IntArray: 11,
  LongArray: 12,
} as const

export type NbtCompound = Map<string, NbtTag>

export type NbtTag =
  | { type: 1 | 2 | 3; value: number }
  | { type: 4; value: bigint }
  | { type: 5 | 6; value: number }
  | { type: 7; value: Int8Array }
  | { type: 8; value: string }
  | { type: 9; elementType: number; value: NbtTag[] }
  | { type: 10; value: NbtCompound }
  | { type: 11; value: Int32Array }
  | { type: 12; value: BigInt64Array }

const MAX_DEPTH = 512

export class NbtError extends Error {}

class Reader {
  private pos = 0
  private readonly view: DataView
  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  get done(): boolean {
    return this.pos >= this.buf.length
  }
  private need(n: number): number {
    if (n < 0 || this.pos + n > this.buf.length) throw new NbtError('unexpected end of NBT data')
    const at = this.pos
    this.pos += n
    return at
  }
  u8(): number {
    return this.view.getUint8(this.need(1))
  }
  i8(): number {
    return this.view.getInt8(this.need(1))
  }
  i16(): number {
    return this.view.getInt16(this.need(2))
  }
  u16(): number {
    return this.view.getUint16(this.need(2))
  }
  i32(): number {
    return this.view.getInt32(this.need(4))
  }
  i64(): bigint {
    return this.view.getBigInt64(this.need(8))
  }
  f32(): number {
    return this.view.getFloat32(this.need(4))
  }
  f64(): number {
    return this.view.getFloat64(this.need(8))
  }
  bytes(n: number): Uint8Array {
    const at = this.need(n)
    return this.buf.subarray(at, at + n)
  }
  string(): string {
    return decodeModifiedUtf8(this.bytes(this.u16()))
  }
  length(): number {
    const n = this.i32()
    if (n < 0) throw new NbtError('negative NBT length')
    return n
  }
}

export function decodeModifiedUtf8(bytes: Uint8Array): string {
  const units: number[] = []
  for (let i = 0; i < bytes.length; ) {
    const a = bytes[i]!
    if (a < 0x80) {
      units.push(a)
      i += 1
    } else if ((a & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      units.push(((a & 0x1f) << 6) | (bytes[i + 1]! & 0x3f))
      i += 2
    } else if ((a & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      units.push(((a & 0x0f) << 12) | ((bytes[i + 1]! & 0x3f) << 6) | (bytes[i + 2]! & 0x3f))
      i += 3
    } else {
      throw new NbtError('invalid modified UTF-8 in NBT string')
    }
  }
  let out = ''
  for (let i = 0; i < units.length; i += 4096) out += String.fromCharCode(...units.slice(i, i + 4096))
  return out
}

export function encodeModifiedUtf8(text: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i) // UTF-16 code units: supplementary characters become two 3-byte surrogates, as Java does
    if (c >= 1 && c <= 0x7f) out.push(c)
    else if (c <= 0x7ff) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f))
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
  }
  if (out.length > 0xffff) throw new NbtError('NBT string is too long')
  return Uint8Array.from(out)
}

function readPayload(r: Reader, type: number, depth: number): NbtTag {
  if (depth > MAX_DEPTH) throw new NbtError('NBT nesting is too deep')
  switch (type) {
    case TAG.Byte:
      return { type, value: r.i8() }
    case TAG.Short:
      return { type, value: r.i16() }
    case TAG.Int:
      return { type, value: r.i32() }
    case TAG.Long:
      return { type, value: r.i64() }
    case TAG.Float:
      return { type, value: r.f32() }
    case TAG.Double:
      return { type, value: r.f64() }
    case TAG.ByteArray:
      return { type, value: Int8Array.from(r.bytes(r.length()), (b) => (b << 24) >> 24) }
    case TAG.String:
      return { type, value: r.string() }
    case TAG.List: {
      const elementType = r.u8()
      const n = r.length()
      if (elementType === TAG.End && n > 0) throw new NbtError('NBT list of End tags')
      const value: NbtTag[] = []
      for (let i = 0; i < n; i++) value.push(readPayload(r, elementType, depth + 1))
      return { type, elementType, value }
    }
    case TAG.Compound: {
      const value: NbtCompound = new Map()
      for (;;) {
        const t = r.u8()
        if (t === TAG.End) break
        const name = r.string()
        value.set(name, readPayload(r, t, depth + 1))
      }
      return { type, value }
    }
    case TAG.IntArray: {
      const n = r.length()
      const value = new Int32Array(n)
      for (let i = 0; i < n; i++) value[i] = r.i32()
      return { type, value }
    }
    case TAG.LongArray: {
      const n = r.length()
      const value = new BigInt64Array(n)
      for (let i = 0; i < n; i++) value[i] = r.i64()
      return { type, value }
    }
    default:
      throw new NbtError(`unknown NBT tag type ${type}`)
  }
}

/** Parse an uncompressed NBT document whose root is a named compound. Returns the root name and its compound. */
export function readNbt(data: Uint8Array): { name: string; root: NbtCompound } {
  if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b) throw new NbtError('compressed NBT is not supported here')
  const r = new Reader(data)
  const type = r.u8()
  if (type !== TAG.Compound) throw new NbtError('NBT root is not a compound')
  const name = r.string()
  const root = readPayload(r, TAG.Compound, 0)
  if (!r.done) throw new NbtError('trailing bytes after the NBT root')
  return { name, root: root.value as NbtCompound }
}

class Writer {
  private chunks: Uint8Array[] = []
  private scratch = new DataView(new ArrayBuffer(8))
  private push(n: number, write: (v: DataView) => void): void {
    write(this.scratch)
    this.chunks.push(new Uint8Array(this.scratch.buffer.slice(0, n)))
  }
  u8(v: number): void {
    this.push(1, (d) => d.setUint8(0, v))
  }
  i8(v: number): void {
    this.push(1, (d) => d.setInt8(0, v))
  }
  i16(v: number): void {
    this.push(2, (d) => d.setInt16(0, v))
  }
  u16(v: number): void {
    this.push(2, (d) => d.setUint16(0, v))
  }
  i32(v: number): void {
    this.push(4, (d) => d.setInt32(0, v))
  }
  i64(v: bigint): void {
    this.push(8, (d) => d.setBigInt64(0, v))
  }
  f32(v: number): void {
    this.push(4, (d) => d.setFloat32(0, v))
  }
  f64(v: number): void {
    this.push(8, (d) => d.setFloat64(0, v))
  }
  raw(b: Uint8Array): void {
    this.chunks.push(b)
  }
  string(s: string): void {
    const b = encodeModifiedUtf8(s)
    this.u16(b.length)
    this.raw(b)
  }
  result(): Uint8Array {
    const total = this.chunks.reduce((n, c) => n + c.length, 0)
    const out = new Uint8Array(total)
    let at = 0
    for (const c of this.chunks) {
      out.set(c, at)
      at += c.length
    }
    return out
  }
}

function writePayload(w: Writer, tag: NbtTag): void {
  switch (tag.type) {
    case TAG.Byte:
      return w.i8(tag.value)
    case TAG.Short:
      return w.i16(tag.value)
    case TAG.Int:
      return w.i32(tag.value)
    case TAG.Long:
      return w.i64(tag.value)
    case TAG.Float:
      return w.f32(tag.value)
    case TAG.Double:
      return w.f64(tag.value)
    case TAG.ByteArray:
      w.i32(tag.value.length)
      return w.raw(new Uint8Array(tag.value.buffer, tag.value.byteOffset, tag.value.byteLength).slice())
    case TAG.String:
      return w.string(tag.value)
    case TAG.List:
      w.u8(tag.value.length === 0 ? tag.elementType : tag.value[0]!.type)
      w.i32(tag.value.length)
      for (const item of tag.value) {
        if (item.type !== tag.value[0]!.type) throw new NbtError('NBT list elements must share one type')
        writePayload(w, item)
      }
      return
    case TAG.Compound:
      for (const [name, child] of tag.value) {
        w.u8(child.type)
        w.string(name)
        writePayload(w, child)
      }
      return w.u8(TAG.End)
    case TAG.IntArray:
      w.i32(tag.value.length)
      for (const v of tag.value) w.i32(v)
      return
    case TAG.LongArray:
      w.i32(tag.value.length)
      for (const v of tag.value) w.i64(v)
      return
  }
}

/** Serialize a named root compound as uncompressed NBT. */
export function writeNbt(root: NbtCompound, name = ''): Uint8Array {
  const w = new Writer()
  w.u8(TAG.Compound)
  w.string(name)
  writePayload(w, { type: TAG.Compound, value: root })
  return w.result()
}

export const nbtString = (value: string): NbtTag => ({ type: TAG.String, value })
export const nbtByte = (value: number): NbtTag => ({ type: TAG.Byte, value })
