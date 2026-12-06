import { crc32, deflateSync } from 'node:zlib'
import { boxRegions, playerBoxes } from '../../src/renderer/lib/skinModel'
import type { Region, SkinModelType } from '../../src/renderer/lib/skinModel'

/**
 * Original pixel art for tests, the wardrobe mock and the built-in default skin. Nothing here copies a Mojang texture: each
 * skin is painted from a small palette onto the standard layout so that the preview can be checked part by part.
 */
type Rgba = [number, number, number, number]

export class Texture {
  readonly pixels: Uint8Array
  constructor(readonly width: number, readonly height: number) {
    this.pixels = new Uint8Array(width * height * 4)
  }

  set(x: number, y: number, [r, g, b, a]: Rgba): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return
    const i = (y * this.width + x) * 4
    this.pixels.set([r, g, b, a], i)
  }

  fill(region: Region, color: Rgba | ((x: number, y: number) => Rgba | null)): void {
    for (let y = 0; y < region.h; y++) {
      for (let x = 0; x < region.w; x++) {
        const value = typeof color === 'function' ? color(x, y) : color
        if (value) this.set(region.x + x, region.y + y, value)
      }
    }
  }

  png(): Buffer {
    const raw = Buffer.alloc((this.width * 4 + 1) * this.height)
    for (let y = 0; y < this.height; y++) {
      raw[y * (this.width * 4 + 1)] = 0
      Buffer.from(this.pixels.buffer, y * this.width * 4, this.width * 4).copy(raw, y * (this.width * 4 + 1) + 1)
    }
    const chunk = (type: string, data: Buffer) => {
      const head = Buffer.alloc(8)
      head.writeUInt32BE(data.length, 0)
      head.write(type, 4, 'ascii')
      const crc = Buffer.alloc(4)
      crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0)
      return Buffer.concat([head, data, crc])
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(this.width, 0)
    ihdr.writeUInt32BE(this.height, 4)
    ihdr.set([8, 6, 0, 0, 0], 8)
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ])
  }
}

const hex = (value: string, alpha = 255): Rgba => [
  Number.parseInt(value.slice(1, 3), 16), Number.parseInt(value.slice(3, 5), 16), Number.parseInt(value.slice(5, 7), 16), alpha,
]
const shade = ([r, g, b, a]: Rgba, k: number): Rgba => [Math.round(r * k), Math.round(g * k), Math.round(b * k), a]

export interface SkinPalette {
  skin: string
  hair: string
  eyes: string
  shirt: string
  accent: string
  pants: string
  shoes: string
  /** Paint a hood on the second layer of the head. */
  hood?: string
  /** Paint a jacket on the second layer of the body and arms. */
  jacket?: string
}

/** A 64 × 64 (or legacy 64 × 32) skin painted from a palette. */
export function paintSkin(palette: SkinPalette, model: SkinModelType = 'classic', legacy = false): Texture {
  const tex = new Texture(64, legacy ? 32 : 64)
  const skin = hex(palette.skin)
  const hair = hex(palette.hair)
  const shirt = hex(palette.shirt)
  const accent = hex(palette.accent)
  const pants = hex(palette.pants)
  const shoes = hex(palette.shoes)
  const noise = (x: number, y: number) => ((x * 7 + y * 13) % 5 === 0 ? 0.9 : 1)

  for (const box of playerBoxes(model, legacy ? 'legacy' : 'modern')) {
    if (box.overlay) continue
    const face = (name: string) => box.faces.find((item) => item.name === name)!
    for (const { name, region } of box.faces) {
      if (box.faces.find((item) => item.region === region && item.name !== name)) continue
      if (box.part === 'head') {
        tex.fill(region, (x, y) => (name === 'top' || y < (name === 'front' ? 2 : name === 'back' ? 6 : 3)) ? shade(hair, noise(x, y)) : skin)
      } else if (box.part === 'body') {
        tex.fill(region, (x, y) => {
          if (name === 'front' && x >= 3 && x <= 4 && y >= 2 && y <= 9) return accent
          if (y >= 10) return shade(pants, 0.85)
          return shade(shirt, noise(x, y))
        })
      } else if (box.part.endsWith('Arm')) {
        tex.fill(region, (_x, y) => (name === 'bottom' || y >= 8 ? skin : y < 5 ? shirt : shade(shirt, 0.85)))
      } else {
        tex.fill(region, (x, y) => (name === 'bottom' || y >= 10 ? shoes : shade(pants, noise(x, y))))
      }
    }
    if (box.part === 'head') {
      const front = face('front').region
      const eyes = hex(palette.eyes)
      const white = hex('#f4f4f4')
      tex.fill({ x: front.x + 1, y: front.y + 4, w: 2, h: 1 }, (x) => (x === 1 ? eyes : white))
      tex.fill({ x: front.x + 5, y: front.y + 4, w: 2, h: 1 }, (x) => (x === 0 ? eyes : white))
      tex.fill({ x: front.x + 3, y: front.y + 6, w: 2, h: 1 }, shade(skin, 0.7))
    }
  }

  if (palette.hood) {
    const hood = hex(palette.hood)
    const regions = boxRegions(32, 0, 8, 8, 8)
    for (const [name, region] of Object.entries(regions)) {
      tex.fill(region, (x, y) => {
        if (name === 'front') return y === 0 || x === 0 || x === 7 ? hood : null
        if (name === 'bottom') return null
        return shade(hood, y % 3 === 0 ? 0.9 : 1)
      })
    }
  }
  if (palette.jacket && !legacy) {
    const jacket = hex(palette.jacket)
    for (const box of playerBoxes(model, 'modern').filter((item) => item.overlay && item.part !== 'headOverlay' && !item.part.includes('Leg'))) {
      for (const { name, region } of box.faces) {
        tex.fill(region, (x, y) => {
          if (name === 'top' || name === 'bottom') return null
          if (box.part === 'bodyOverlay' && name === 'front' && x >= 3 && x <= 4) return null
          return y < (box.part === 'bodyOverlay' ? 11 : 9) ? shade(jacket, noise(x, y)) : null
        })
      }
    }
  }
  return tex
}

export interface CapePalette {
  base: string
  edge: string
  emblem: string
}

/** A 64 × 32 cape: the outer side at (1, 1) carries an emblem, the inner side is plain. */
export function paintCape(palette: CapePalette): Texture {
  const tex = new Texture(64, 32)
  const base = hex(palette.base)
  const edge = hex(palette.edge)
  const emblem = hex(palette.emblem)
  const regions = boxRegions(0, 0, 10, 16, 1)
  tex.fill(regions.front, (x, y) => {
    if (x === 0 || x === 9 || y === 15) return edge
    const dx = Math.abs(x - 4.5)
    const dy = Math.abs(y - 6.5)
    if (dx + dy <= 3) return emblem
    return y % 4 === 0 ? shade(base, 0.92) : base
  })
  tex.fill(regions.back, shade(base, 0.7))
  for (const name of ['left', 'right', 'top', 'bottom'] as const) tex.fill(regions[name], edge)
  // Elytra wings (22, 0) reuse the cape colours.
  tex.fill({ x: 22, y: 0, w: 24, h: 22 }, (x, y) => ((x + y) % 6 === 0 ? edge : base))
  return tex
}
