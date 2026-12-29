import { lazy, Suspense, useId, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronDown, Download, LoaderCircle, Package, Pin, Search } from 'lucide-react'
import type { LauncherBridge } from '@shared/ipc'
import type { SourceKind } from '@shared/mods'
import { t } from '../i18n/t'
import { StatusIcon } from './Status'
import { IconButton } from './ui/Button'

const CatalogProjectDetails = lazy(() => import('../screens/CatalogProjectDetails'))
const downloads = new Intl.NumberFormat('ru', { notation: 'compact' })
const whole = new Intl.NumberFormat('ru')

function CatalogIcon({ icon }: { icon: string | null }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="catalog-icon" aria-hidden>
      {icon && !failed
        ? <img src={icon} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
        : <Package size={23} />}
    </span>
  )
}

export function CatalogSearch({ label, value, onChange }: { label: string; value: string; onChange(value: string): void }) {
  return (
    <label className="catalog-search">
      <Search size={17} aria-hidden />
      <input type="search" aria-label={label} placeholder={label} maxLength={120} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  )
}

/** Keeps the version of one mod or plugin. */
export function PinButton({ name, pinned, disabled, onClick }: { name: string; pinned: boolean; disabled: boolean; onClick(): void }) {
  return (
    <IconButton label={t(pinned ? 'mods.unpin' : 'mods.pin', { name })} aria-pressed={pinned} disabled={disabled} onClick={onClick}>
      <Pin size={17} aria-hidden fill={pinned ? 'currentColor' : 'none'} />
    </IconButton>
  )
}

export function CatalogMore({ busy, onClick }: { busy: boolean; onClick(): void }) {
  return (
    <div className="catalog-more">
      <IconButton label={t('catalog.more')} disabled={busy} onClick={onClick}>
        {busy ? <LoaderCircle size={17} className="animate-spin" aria-hidden /> : <ChevronDown size={17} aria-hidden />}
      </IconButton>
    </div>
  )
}

/** One project or file: the picture, the words, the page of the project when there is one, and what can be done (`children`). */
export function CatalogRow({ bridge, mod, kind, version, installedVersion, about, badges, disabled, open, onToggle, page, children }: {
  bridge: LauncherBridge['mods']
  /** `id` null — a file that is not from Modrinth. */
  mod: { id: string | null; title: string; icon: string | null; downloads?: number }
  kind: SourceKind
  version: string
  installedVersion?: string | undefined
  about: string
  badges?: ReactNode
  disabled: boolean
  open: boolean
  onToggle(): void
  /** What opens under the row instead of the page on Modrinth. */
  page?: ReactNode
  children: ReactNode
}) {
  const detailsId = useId()
  const { id, title } = mod, more = Boolean(page) || id !== null
  return (
    <li className="catalog-row" data-disabled={disabled || undefined}>
      <CatalogIcon icon={mod.icon} />
      <div className="catalog-details">
        <strong>{title}</strong>
        {installedVersion && <small className="catalog-version">{installedVersion}</small>}
        {badges}
        <p>{about}</p>
      </div>
      {!open && mod.downloads !== undefined && <span className="catalog-downloads" title={t('catalog.downloads', { count: whole.format(mod.downloads) })}>
        <Download size={13} aria-hidden />
        <span aria-hidden>{downloads.format(mod.downloads)}</span>
        <span className="sr-only">{t('catalog.downloads', { count: whole.format(mod.downloads) })}</span>
      </span>}
      <div className="catalog-actions" aria-live="polite">
        {more && (
          <IconButton label={t(open ? 'catalog.collapse' : 'catalog.expand', { name: title })} aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>
            <ChevronDown size={17} aria-hidden />
          </IconButton>
        )}
        {children}
      </div>
      {more && (
        <div id={detailsId} className="catalog-project" hidden={!open}>
          {open && (page || (id !== null && <Suspense fallback={<StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.loadingDetails')} />}>
            <CatalogProjectDetails key={`${version}:${kind}:${id}`} bridge={bridge} id={id} kind={kind} version={version} />
          </Suspense>))}
        </div>
      )}
    </li>
  )
}
