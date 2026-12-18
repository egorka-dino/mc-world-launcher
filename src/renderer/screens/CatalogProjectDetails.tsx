import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, ExternalLink, Gamepad2, LoaderCircle, RotateCw } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { LauncherBridge } from '@shared/ipc'
import { MAX_CATALOG_BODY } from '@shared/mods'
import type { CatalogDetails, ModDetailsRequest } from '@shared/mods'
import { invoke } from '../bridge'
import { StatusIcon } from '../components/Status'
import { Button, IconButton } from '../components/ui/Button'
import { catalogCategories } from '../i18n/catalogCategories'
import { t } from '../i18n/t'

const whole = new Intl.NumberFormat('ru')
const markdownPlugins = [remarkGfm]

function Gallery({ images }: { images: CatalogDetails['gallery'] }) {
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

function Readme({ body, id, bridge }: { body: string; id: string; bridge: LauncherBridge['mods'] }) {
  const [translation, setTranslation] = useState<string>()
  const [original, setOriginal] = useState(false)
  useEffect(() => {
    if (!body.trim() || body.length > MAX_CATALOG_BODY) return
    let active = true
    void invoke(() => bridge.translations({ field: 'body', items: [{ id, text: body }] })).then((result) => {
      if (active && result.ok) setTranslation(result.value.find((value) => value.id === id)?.text)
    })
    return () => { active = false }
  }, [body, id, bridge])

  const localized = !original && translation && translation !== body
  return (
    <div className="catalog-markdown" aria-label={t(localized ? 'catalog.localizedDescription' : 'catalog.originalDescription')}>
      {translation && translation !== body && (
        <Button className="catalog-markdown-toggle" variant="ghost" onClick={() => setOriginal(!original)}>
          {t(original ? 'catalog.showTranslation' : 'catalog.showOriginal')}
        </Button>
      )}
      <Markdown
        skipHtml
        remarkPlugins={markdownPlugins}
        components={{
          a: ({ children }) => children,
          img: ({ alt }) => alt || null,
        }}
      >{localized ? translation : body}</Markdown>
    </div>
  )
}

export default function CatalogProjectDetails({ bridge, id, kind, version }: ModDetailsRequest & { bridge: LauncherBridge['mods'] }) {
  const [result, setResult] = useState<Awaited<ReturnType<LauncherBridge['mods']['details']>>>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    void invoke(() => bridge.details({ id, kind, version })).then((result) => {
      if (active) setResult(result)
    })
    return () => { active = false }
  }, [bridge, id, kind, version, attempt])

  if (!result) return <div role="status"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.loadingDetails')} /></div>
  if (!result.ok) return (
    <div role="alert" className="catalog-error">
      {t('catalog.detailsFailed')}
      <IconButton label={t('action.retry')} onClick={() => { setResult(undefined); setAttempt(attempt + 1) }}>
        <RotateCw size={17} aria-hidden />
      </IconButton>
    </div>
  )

  const details = result.value
  const categories = catalogCategories(details.categories)
  const compatibility = details.compatible === null ? 'catalog.compatibilityUnknown'
    : details.compatible ? 'catalog.compatible' : 'catalog.incompatible'
  return (
    <>
      <div className="catalog-project-meta">
        <span><Gamepad2 size={16} aria-hidden />{t(compatibility, { version })}</span>
        <span><Download size={15} aria-hidden />{t('catalog.downloads', { count: whole.format(details.downloads) })}</span>
        <a href={details.url} target="_blank" rel="noreferrer" aria-label={t('catalog.openModrinth')} title={t('catalog.openModrinth')}>
          <ExternalLink size={16} aria-hidden />
        </a>
      </div>
      {categories.length > 0 && (
        <ul className="catalog-categories" aria-label={t('catalog.categories')}>
          {categories.map((category) => <li key={category}>{category}</li>)}
        </ul>
      )}
      {details.supportedVersions.length > 0 && (
        <details className="catalog-versions">
          <summary>{t('catalog.projectVersions')}</summary>
          <p>{details.supportedVersions.join(' · ')}</p>
        </details>
      )}
      <Gallery images={details.gallery} />
      {details.body.trim() && <Readme id={id} body={details.body} bridge={bridge} />}
    </>
  )
}
