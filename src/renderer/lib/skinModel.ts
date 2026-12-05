/**
 * Geometry of the Minecraft player model for the wardrobe preview (ARCHITECTURE §17). Pure data: the renderer turns each
 * face into a CSS 3D plane whose background is the texture, so the preview needs no WebGL or extra library.
 *
 * Coordinates are texels of a 64-wide texture. The figure is 16 texels wide and 32 tall, y grows downward, z toward the
 * viewer, and the player faces the viewer. "right" is the player's right (the viewer's left when seen from the front).
 */
export type FaceName = 'front' | 'back' | 'right' | 'left' | 'top' | 'bottom'
export type SkinModelType = 'classic' | 'slim'
export type SkinLayout = 'modern' | 'legacy'

export interface Region {
  x: number
  y: number
  w: number
  h: number
}

export interface ModelFace {
  name: FaceName
  region: Region
  /** Mirror the region horizontally (legacy skins reuse the right limbs for the left ones). */
  flip: boolean
}

export interface ModelBox {
  part: string
  /** Second layer (hat, jacket, sleeves, trousers), drawn slightly larger than the base box. */
  overlay: boolean
  /** Centre of the box in figure texels. */
  center: [number, number, number]
  size: [number, number, number]
  /** How much the box grows on every side (texels). */
  inflate: number
  faces: ModelFace[]
}

/** The six regions of a box unwrapped at texture offset (u, v), as Minecraft lays them out. */
export function boxRegions(u: number, v: number, w: number, h: number, d: number): Record<FaceName, Region> {
  return {
    top: { x: u + d, y: v, w, h: d },
    bottom: { x: u + d + w, y: v, w, h: d },
    right: { x: u, y: v + d, w: d, h },
    front: { x: u + d, y: v + d, w, h },
    left: { x: u + d + w, y: v + d, w: d, h },
    back: { x: u + d + w + d, y: v + d, w, h },
  }
}

const FACE_ORDER: FaceName[] = ['back', 'right', 'left', 'top', 'bottom', 'front']

function faces(u: number, v: number, w: number, h: number, d: number, mirrored = false): ModelFace[] {
  const regions = boxRegions(u, v, w, h, d)
  return FACE_ORDER.map((name) => {
    // A mirrored limb swaps its outer and inner sides as well as flipping every face.
    const source = mirrored && name === 'left' ? 'right' : mirrored && name === 'right' ? 'left' : name
    return { name, region: regions[source], flip: mirrored }
  })
}

interface PartSpec {
  part: string
  center: [number, number, number]
  size: [number, number, number]
  base: [number, number]
  overlay: [number, number] | null
  /** Legacy textures have no own left limbs: mirror these base coordinates instead. */
  legacyMirror?: [number, number]
}

function parts(model: SkinModelType): PartSpec[] {
  const arm = model === 'slim' ? 3 : 4
  const reach = arm / 2
  return [
    { part: 'head', center: [8, 4, 0], size: [8, 8, 8], base: [0, 0], overlay: [32, 0] },
    { part: 'body', center: [8, 14, 0], size: [8, 12, 4], base: [16, 16], overlay: [16, 32] },
    { part: 'rightArm', center: [4 - reach, 14, 0], size: [arm, 12, 4], base: [40, 16], overlay: [40, 32] },
    { part: 'leftArm', center: [12 + reach, 14, 0], size: [arm, 12, 4], base: [32, 48], overlay: [48, 48], legacyMirror: [40, 16] },
    { part: 'rightLeg', center: [6, 26, 0], size: [4, 12, 4], base: [0, 16], overlay: [0, 32] },
    { part: 'leftLeg', center: [10, 26, 0], size: [4, 12, 4], base: [16, 48], overlay: [0, 48], legacyMirror: [0, 16] },
  ]
}

/** Every box of the player, base layer first, for a skin of the given layout and arm model. */
export function playerBoxes(model: SkinModelType, layout: SkinLayout): ModelBox[] {
  const boxes: ModelBox[] = []
  const specs = parts(model)
  for (const spec of specs) {
    const [w, h, d] = spec.size
    const mirror = layout === 'legacy' ? spec.legacyMirror : undefined
    const [u, v] = mirror ?? spec.base
    boxes.push({ part: spec.part, overlay: false, center: spec.center, size: spec.size, inflate: 0, faces: faces(u, v, w, h, d, Boolean(mirror)) })
  }
  for (const spec of specs) {
    // Legacy skins have only the hat as a second layer.
    if (!spec.overlay || (layout === 'legacy' && spec.part !== 'head')) continue
    const [w, h, d] = spec.size
    const [u, v] = spec.overlay
    boxes.push({
      part: `${spec.part}Overlay`, overlay: true, center: spec.center, size: spec.size,
      inflate: spec.part === 'head' ? 0.5 : 0.25, faces: faces(u, v, w, h, d),
    })
  }
  return boxes
}

/**
 * The cape hangs from the shoulders behind the body. Its outer side (texture region 1,1) faces backward, the side at
 * (12,1) faces the player's back.
 */
export function capeBox(): ModelBox {
  const regions = boxRegions(0, 0, 10, 16, 1)
  return {
    part: 'cape', overlay: false, center: [8, 16, -2.6], size: [10, 16, 1], inflate: 0,
    faces: [
      { name: 'back', region: regions.front, flip: false },
      { name: 'front', region: regions.back, flip: false },
      { name: 'right', region: regions.left, flip: false },
      { name: 'left', region: regions.right, flip: false },
      { name: 'top', region: regions.top, flip: false },
      { name: 'bottom', region: regions.bottom, flip: false },
    ],
  }
}

/** Width and height in texels of one face of a box. */
export function faceSize(name: FaceName, [w, h, d]: [number, number, number]): [number, number] {
  if (name === 'front' || name === 'back') return [w, h]
  if (name === 'left' || name === 'right') return [d, h]
  return [w, d]
}

/** CSS transform that puts a face, centred on its box centre, onto the box surface (unit: px per texel). */
export function faceTransform(name: FaceName, [w, h, d]: [number, number, number], unit: number): string {
  switch (name) {
    case 'front': return `translateZ(${(d / 2) * unit}px)`
    case 'back': return `rotateY(180deg) translateZ(${(d / 2) * unit}px)`
    case 'right': return `rotateY(-90deg) translateZ(${(w / 2) * unit}px)`
    case 'left': return `rotateY(90deg) translateZ(${(w / 2) * unit}px)`
    case 'top': return `rotateX(90deg) translateZ(${(h / 2) * unit}px)`
    case 'bottom': return `rotateX(-90deg) translateZ(${(h / 2) * unit}px)`
  }
}

/** Front-facing parts of the flat thumbnail: base layer first, then the second layer where the layout has one. */
export function frontRegions(model: SkinModelType, layout: SkinLayout): { part: string; rect: Region; region: Region; flip: boolean }[] {
  return playerBoxes(model, layout).map((box) => {
    const face = box.faces.find((item) => item.name === 'front')!
    const [w, h] = box.size
    const grow = box.inflate
    return {
      part: box.part,
      rect: { x: box.center[0] - w / 2 - grow, y: box.center[1] - h / 2 - grow, w: w + grow * 2, h: h + grow * 2 },
      region: face.region,
      flip: face.flip,
    }
  })
}
