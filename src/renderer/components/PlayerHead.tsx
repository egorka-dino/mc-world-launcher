import { useState } from 'react'
import { clsx } from 'clsx'
import { headUrl } from '@shared/skins'

/** 8 × 8 face shown when there is no skin to ask for (nickname-only play) or the site has none / cannot be reached. */
export function DefaultHead({ size, className }: { size: number; className?: string | undefined }) {
  return (
    <svg
      data-testid="default-head"
      aria-hidden
      viewBox="0 0 8 8"
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className={clsx('shrink-0 rounded-[2px]', className)}
    >
      <rect width="8" height="8" fill="#b98a5e" />
      <rect width="8" height="2" fill="#4a3424" />
      <rect y="2" width="1" height="2" fill="#4a3424" />
      <rect x="7" y="2" width="1" height="2" fill="#4a3424" />
      <rect x="1" y="4" width="2" height="1" fill="#f2f2f2" />
      <rect x="2" y="4" width="1" height="1" fill="#2f4f8a" />
      <rect x="5" y="4" width="2" height="1" fill="#f2f2f2" />
      <rect x="5" y="4" width="1" height="1" fill="#2f4f8a" />
      <rect x="3" y="6" width="2" height="1" fill="#8a5a3c" />
    </svg>
  )
}

/**
 * The player's head from their MC-World skin (`/api/skins/head/<nick>.png`). Falls back to the default head when there is
 * no nickname, the name cannot be asked for, or the picture does not load (no skin on the site, no internet).
 */
export function PlayerHead({ nickname, size = 24, className }: { nickname: string | null | undefined; size?: number; className?: string }) {
  return <HeadImage src={headUrl(nickname)} size={size} className={className} />
}

export function HeadImage({ src, size, className }: { src: string | null; size: number; className?: string | undefined }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (src === null || failed === src) return <DefaultHead size={size} className={className} />
  return (
    <img
      key={src}
      src={src}
      alt=""
      aria-hidden
      width={size}
      height={size}
      draggable={false}
      referrerPolicy="no-referrer"
      className={clsx('shrink-0 rounded-[2px] [image-rendering:pixelated]', className)}
      onError={() => setFailed(src)}
    />
  )
}
