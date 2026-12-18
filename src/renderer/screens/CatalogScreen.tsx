import { useEffect, useRef, useState } from 'react'
import { Box, Check, ChevronDown, Download, HardDrive, LoaderCircle, Package, Plus, Power, RotateCw, Search, Trash2 } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import type { CatalogMod, ModChange, ModList, ModPage } from '@shared/mods'
import { invoke } from '../bridge'
import { StatusIcon } from '../components/Status'
import { IconButton } from '../components/ui/Button'
import { errorCopy, t } from '../i18n/t'

const downloads = new Intl.NumberFormat('ru', { notation: 'compact' })
const whole = new Intl.NumberFormat('ru')

function ModIcon({ mod }: { mod: CatalogMod }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="catalog-icon" aria-hidden>
      {mod.icon && !failed
        ? <img src={mod.icon} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
        : <Package size={23} />}
    </span>
  )
}

export function CatalogScreen({ bridge, version, locked }: { bridge: LauncherBridge['mods']; version: string; locked: boolean }) {
  const [view, setView] = useState<'browse' | 'installed'>('browse')
  const [query, setQuery] = useState('')
  const [list, setList] = useState<ModList>()
  const [page, setPage] = useState<ModPage>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [listError, setListError] = useState<PublicError>()
  const [searchError, setSearchError] = useState<PublicError>()
  const [changeError, setChangeError] = useState<PublicError>()
  const [revisions, setRevisions] = useState({ list: 0, search: 0 })
  const [changing, setChanging] = useState<string>()
  const searchGeneration = useRef(0)

  useEffect(() => {
    let active = true
    void invoke(() => bridge.list(version)).then((result) => {
      if (!active) return
      if (result.ok) setList(result.value)
      else setListError(result.error)
    })
    return () => { active = false }
  }, [bridge, version, revisions.list])

  const supported = list?.supported
  useEffect(() => {
    if (!supported) return
    let active = true
    const timer = setTimeout(() => {
      void invoke(() => bridge.search({ version, query, offset: 0 })).then((result) => {
        if (!active) return
        if (result.ok) setPage(result.value)
        else setSearchError(result.error)
      })
    }, query ? 250 : 0)
    return () => { active = false; clearTimeout(timer) }
  }, [bridge, version, query, supported, revisions.search])

  async function more() {
    const previous = page
    if (!previous || previous.next == null || loadingMore) return
    const offset = previous.next
    const generation = searchGeneration.current
    setLoadingMore(true)
    setSearchError(undefined)
    const result = await invoke(() => bridge.search({ version, query, offset }))
    if (generation !== searchGeneration.current) return
    setLoadingMore(false)
    if (result.ok) {
      setPage((current) => current === previous ? {
        items: [...previous.items, ...result.value.items.filter((item) => !previous.items.some(({ id }) => id === item.id))],
        next: result.value.next,
      } : current)
    } else {
      setSearchError(result.error)
    }
  }

  async function change(mod: CatalogMod, action: ModChange['action']) {
    setChanging(mod.id)
    setChangeError(undefined)
    const result = await invoke(() => bridge.change({ version, id: mod.id, action }))
    if (result.ok) setList(result.value)
    else setChangeError(result.error)
    setChanging(undefined)
  }

  function retry() {
    if (listError) {
      setListError(undefined)
      setRevisions((previous) => ({ ...previous, list: previous.list + 1 }))
    } else if (page) {
      void more()
    } else {
      setSearchError(undefined)
      setRevisions((previous) => ({ ...previous, search: previous.search + 1 }))
    }
  }

  const error = listError ?? (view === 'browse' ? searchError : undefined)
  const installed = new Map(list?.items.map((mod) => [mod.id, mod]))
  const items = view === 'installed' ? list?.items : page?.items
  const unavailable = view === 'browse' && supported === false
  const busy = locked || Boolean(changing)
  return (
    <section className="workspace-page catalog" aria-label={t('nav.catalog')}>
      <header className="catalog-toolbar">
        <h1>{t('nav.catalog')}</h1>
        <span className="catalog-target" aria-label={`Minecraft ${version}, Fabric`}>{version} · Fabric</span>
        <div className="catalog-views">
          <IconButton label={t('catalog.browse')} aria-pressed={view === 'browse'} onClick={() => setView('browse')}>
            <Box size={18} aria-hidden />
          </IconButton>
          <IconButton label={t('catalog.installed')} aria-pressed={view === 'installed'} onClick={() => setView('installed')}>
            <HardDrive size={18} aria-hidden />
          </IconButton>
        </div>
      </header>
      {view === 'browse' && supported && (
        <label className="catalog-search">
          <Search size={17} aria-hidden />
          <input type="search" aria-label={t('catalog.search')} placeholder={t('catalog.search')} maxLength={120} value={query} onChange={(event) => {
            searchGeneration.current++
            setQuery(event.target.value)
            setPage(undefined)
            setSearchError(undefined)
            setLoadingMore(false)
          }} />
        </label>
      )}
      {changeError && <p className="catalog-error" role="alert">{errorCopy(changeError).title}</p>}
      {error && (
        <div className="catalog-error" role="alert">
          {errorCopy(error).title}
          <IconButton label={t('action.retry')} onClick={retry}><RotateCw size={17} aria-hidden /></IconButton>
        </div>
      )}
      {unavailable ? <p className="workspace-state">{t('catalog.unsupported')}</p>
        : !items && !error ? <div className="workspace-state" role="status"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.loading')} /></div>
        : items?.length === 0 && !error ? <p className="workspace-state">{t(view === 'browse' ? 'catalog.noResults' : 'catalog.noInstalled')}</p>
        : null}
      {items && items.length > 0 && (
        <ul className="workspace-panel catalog-list" aria-label={t(view === 'browse' ? 'catalog.browse' : 'catalog.installed')}>
          {items.map((mod) => {
            const local = installed.get(mod.id)
            return (
              <li key={mod.id} className="catalog-row" data-disabled={local && !local.enabled ? true : undefined}>
                <ModIcon mod={mod} />
                <div className="catalog-details">
                  <strong>{mod.title}</strong>
                  {view === 'installed' && local && <small className="catalog-version">{local.version}</small>}
                  <p>{mod.description}</p>
                </div>
                <span className="catalog-downloads" title={t('catalog.downloads', { count: whole.format(mod.downloads) })}>
                  <Download size={13} aria-hidden />
                  <span aria-hidden>{downloads.format(mod.downloads)}</span>
                  <span className="sr-only">{t('catalog.downloads', { count: whole.format(mod.downloads) })}</span>
                </span>
                <div className="catalog-actions" aria-live="polite">
                  {changing === mod.id ? (
                    <StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.working', { name: mod.title })} />
                  ) : view === 'installed' && local ? (
                    <>
                      <IconButton label={t(local.enabled ? 'catalog.disable' : 'catalog.enable', { name: mod.title })} disabled={busy} onClick={() => void change(mod, local.enabled ? 'disable' : 'enable')}>
                        <Power size={17} aria-hidden data-enabled={local.enabled} />
                      </IconButton>
                      <IconButton label={t('catalog.remove', { name: mod.title })} disabled={busy} onClick={() => void change(mod, 'remove')}>
                        <Trash2 size={17} aria-hidden />
                      </IconButton>
                    </>
                  ) : local?.enabled ? (
                    <StatusIcon icon={Check} tone="ok" label={t('catalog.installedMod', { name: mod.title })} />
                  ) : (
                    <IconButton
                      label={t(local ? 'catalog.enable' : 'catalog.install', { name: mod.title })}
                      disabled={busy || !list}
                      onClick={() => void change(mod, local ? 'enable' : 'install')}
                    >{local ? <Power size={17} aria-hidden /> : <Plus size={17} aria-hidden />}</IconButton>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {view === 'browse' && page?.next != null && !error && (
        <div className="catalog-more">
          <IconButton label={t('catalog.more')} disabled={loadingMore} onClick={() => void more()}>
            {loadingMore ? <LoaderCircle size={17} className="animate-spin" aria-hidden /> : <ChevronDown size={17} aria-hidden />}
          </IconButton>
        </div>
      )}
    </section>
  )
}
