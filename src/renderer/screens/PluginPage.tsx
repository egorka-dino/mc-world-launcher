import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { McWorldPlugin } from '@shared/plugins'
import { Gallery } from '../components/Gallery'
import { SafeMarkdown } from '../components/SafeMarkdown'
import { t } from '../i18n/t'

const day = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric' })

/** The page of a plugin from the MC World catalog. */
export default function PluginPage({ plugin }: { plugin: McWorldPlugin }) {
  const { cover, gallery, requirements, description, versions, license, repository } = plugin
  const [covered, setCovered] = useState(true)
  return (
    <>
      {cover && covered && <img className="plugin-cover" src={cover} alt="" referrerPolicy="no-referrer" onError={() => setCovered(false)} />}
      {requirements.length > 0 && (
        <section className="plugin-needs">
          <h3>{t('plugins.needs')}</h3>
          <ul>{requirements.map((need) => <li key={need}>{need}</li>)}</ul>
        </section>
      )}
      {description.trim() && <div className="catalog-markdown"><SafeMarkdown>{description}</SafeMarkdown></div>}
      <Gallery images={gallery.map(({ url, alt }) => ({ url, title: alt || null }))} />
      <details className="catalog-versions">
        <summary>{t('plugins.versions')}</summary>
        <ul className="plugin-versions">
          {versions.map(({ version, publishedAt, changelog }) => (
            <li key={version}>
              <strong>{version}</strong> <time dateTime={publishedAt}>{day.format(new Date(publishedAt))}</time>
              {changelog.trim() && <div className="catalog-markdown"><SafeMarkdown>{changelog}</SafeMarkdown></div>}
            </li>
          ))}
        </ul>
      </details>
      <div className="catalog-project-meta">
        {license && <span>{t('plugins.license', { name: license })}</span>}
        {repository && (
          <a href={repository} target="_blank" rel="noreferrer" aria-label={t('plugins.code')} title={t('plugins.code')}><ExternalLink size={16} aria-hidden /></a>
        )}
      </div>
    </>
  )
}
