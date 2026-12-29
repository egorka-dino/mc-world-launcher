import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { t } from '../i18n/t'
import { IconButton } from './ui/Button'

export function Gallery({ images }: { images: { url: string; title: string | null }[] }) {
  const [index, setIndex] = useState(0)
  const image = images[index]
  if (!image) return null
  const label = t('catalog.screenshot', { index: index + 1, total: images.length })

  return (
    <figure className="catalog-gallery">
      <img src={image.url} alt={image.title || label} referrerPolicy="no-referrer" />
      {images.length > 1 && <figcaption className="catalog-gallery-nav">
        <IconButton label={t('catalog.previousScreenshot')} tooltip="top" onClick={() => setIndex((index + images.length - 1) % images.length)}>
          <ChevronLeft size={17} aria-hidden />
        </IconButton>
        <span aria-live="polite" aria-label={label}>{index + 1} / {images.length}</span>
        <IconButton label={t('catalog.nextScreenshot')} tooltip="top" onClick={() => setIndex((index + 1) % images.length)}>
          <ChevronRight size={17} aria-hidden />
        </IconButton>
      </figcaption>}
    </figure>
  )
}
