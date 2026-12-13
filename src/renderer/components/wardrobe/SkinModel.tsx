import { useRef } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import { capeBox, faceSize, faceTransform, frontRegions, playerBoxes } from '../../lib/skinModel'
import type { ModelBox, SkinLayout, SkinModelType } from '../../lib/skinModel'

/** A texture the preview can draw: a PNG data URL (or bundled asset URL) and the texels of a 64-wide layout. */
export interface PreviewTexture {
  src: string
  layout: SkinLayout
}

const UNIT = 7
export const FRONT_YAW = -24
export const BACK_YAW = 156
export const MIN_ZOOM = 0.8
export const MAX_ZOOM = 1.3

function textureStyle(variable: '--skin' | '--cape', texture: PreviewTexture, unit: number): CSSProperties {
  return {
    [variable]: `url("${texture.src}")`,
    [`${variable}-size`]: `${64 * unit}px ${(texture.layout === 'legacy' ? 32 : 64) * unit}px`,
  } as CSSProperties
}

function Box({ box, unit, texture }: { box: ModelBox; unit: number; texture: '--skin' | '--cape' }) {
  const [cx, cy, cz] = box.center
  const [w, h, d] = box.size
  const grow = box.inflate
  const scale = grow ? ` scale3d(${(w + grow * 2) / w}, ${(h + grow * 2) / h}, ${(d + grow * 2) / d})` : ''
  // The cape hangs from the shoulders and tilts back a little, like in the game.
  const place = box.part === 'cape'
    ? `translate3d(${cx * unit}px, ${(cy - h / 2) * unit}px, ${cz * unit}px) rotateX(-9deg) translateY(${(h / 2) * unit}px)`
    : `translate3d(${cx * unit}px, ${cy * unit}px, ${cz * unit}px)${scale}`
  return (
    <span className="skin-box" data-part={box.part} style={{ transform: place }}>
      {box.faces.map((face) => {
        const [fw, fh] = faceSize(face.name, box.size)
        return (
          <i
            key={face.name}
            className="skin-face"
            data-face={face.name}
            style={{
              width: fw * unit,
              height: fh * unit,
              left: (-fw * unit) / 2,
              top: (-fh * unit) / 2,
              backgroundImage: `var(${texture})`,
              backgroundSize: `var(${texture}-size)`,
              backgroundPosition: `${-face.region.x * unit}px ${-face.region.y * unit}px`,
              transform: `${faceTransform(face.name, box.size, unit)}${face.flip ? ' scaleX(-1)' : ''}`,
            }}
          />
        )
      })}
    </span>
  )
}

/**
 * Full-figure preview of a skin with an optional cape, drawn as CSS 3D boxes from the texture itself. Drag or use the
 * arrow keys to turn it; the parent owns yaw and zoom so its buttons and the keyboard share one state.
 */
export function SkinModel({
  skin,
  model,
  cape,
  yaw,
  zoom,
  label,
  describedBy,
  hint,
  onYaw,
}: {
  skin: PreviewTexture
  model: SkinModelType
  cape: PreviewTexture | null
  yaw: number
  zoom: number
  label: string
  describedBy?: string
  /** How to turn the model, shown as the hover tooltip. */
  hint?: string
  onYaw(next: number): void
}) {
  const drag = useRef<{ x: number; yaw: number; pointer: number }>(undefined)

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { x: event.clientX, yaw, pointer: event.pointerId }
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId) return
    onYaw(start.yaw + (event.clientX - start.x) * 0.9)
  }
  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer === event.pointerId) drag.current = undefined
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      onYaw(yaw + (event.key === 'ArrowLeft' ? -15 : 15))
    }
  }

  const boxes = playerBoxes(model, skin.layout)
  return (
    <div
      className="skin-stage"
      role="img"
      tabIndex={0}
      aria-label={label}
      aria-describedby={describedBy}
      title={hint}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerUp}
      onKeyDown={keyDown}
    >
      <div className="skin-shadow" aria-hidden />
      <div
        className="skin-figure"
        aria-hidden
        data-model={model}
        data-layout={skin.layout}
        style={{
          width: 16 * UNIT,
          height: 32 * UNIT,
          transform: `scale(${zoom}) rotateX(-8deg) rotateY(${yaw}deg)`,
          ...textureStyle('--skin', skin, UNIT),
          ...(cape ? textureStyle('--cape', cape, UNIT) : {}),
        }}
      >
        {boxes.map((box) => (
          <Box key={box.part} box={box} unit={UNIT} texture="--skin" />
        ))}
        {cape && <Box box={capeBox()} unit={UNIT} texture="--cape" />}
      </div>
    </div>
  )
}

/** Flat front view of a skin for collection tiles. */
export function SkinThumb({ skin, model, size = 3 }: { skin: PreviewTexture; model: SkinModelType; size?: number }) {
  return (
    <span className="skin-thumb" aria-hidden style={{ width: 16 * size, height: 32 * size, ...textureStyle('--skin', skin, size) }}>
      {frontRegions(model, skin.layout).map(({ part, rect, region, flip }) => (
        <i
          key={part}
          style={{
            left: rect.x * size,
            top: rect.y * size,
            width: rect.w * size,
            height: rect.h * size,
            backgroundImage: 'var(--skin)',
            backgroundSize: `${(64 * rect.w) / region.w * size}px ${((skin.layout === 'legacy' ? 32 : 64) * rect.h) / region.h * size}px`,
            backgroundPosition: `${(-region.x * rect.w) / region.w * size}px ${(-region.y * rect.h) / region.h * size}px`,
            transform: flip ? 'scaleX(-1)' : undefined,
          }}
        />
      ))}
    </span>
  )
}

/** The outer side of a cape (texture region 1,1, 10 × 16) for collection tiles. */
export function CapeThumb({ cape, size = 3 }: { cape: PreviewTexture; size?: number }) {
  return (
    <span
      className="cape-thumb"
      aria-hidden
      style={{
        width: 10 * size,
        height: 16 * size,
        backgroundImage: `url("${cape.src}")`,
        backgroundSize: `${64 * size}px ${32 * size}px`,
        backgroundPosition: `${-1 * size}px ${-1 * size}px`,
      }}
    />
  )
}
