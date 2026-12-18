import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Box, Check, ChevronDown, Download, HardDrive, LoaderCircle, Package, Palette, Plus, Power, Puzzle, RotateCw, Search, Sparkles, Trash2 } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import { MOD_PAGE_SIZE } from '@shared/mods'
import type { CatalogKind, CatalogMod, ModChange, ModList, ModPage } from '@shared/mods'
import { invoke } from '../bridge'
import { StatusIcon } from '../components/Status'
import { IconButton } from '../components/ui/Button'
import { errorCopy, t } from '../i18n/t'

const CatalogProjectDetails = lazy(() => import('./CatalogProjectDetails'))

const downloads = new Intl.NumberFormat('ru', { notation: 'compact' })
const whole = new Intl.NumberFormat('ru')

const SEARCH = { mod: 'catalog.search', shader: 'catalog.searchShaders', resourcepack: 'catalog.searchResourcepacks' } as const
const EMPTY = {
  browse: { mod: 'catalog.noResults', shader: 'catalog.noShaders', resourcepack: 'catalog.noResourcepacks' },
  installed: { mod: 'catalog.noInstalled', shader: 'catalog.noInstalledShaders', resourcepack: 'catalog.noInstalledResourcepacks' },
} as const

function ModIcon({ mod }: { mod: CatalogMod }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="catalog-icon" aria-hidden>
      {mod.icon && !failed
        ? <img src={mod.icon} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
        : <Package size={23} />}
    </span>
  )
}

export function CatalogScreen({ bridge, version, locked }: { bridge: LauncherBridge['mods']; version: string; locked: boolean }) {
  const [view, setView] = useState<'browse' | 'installed'>('browse')
  const [kind, setKind] = useState<CatalogKind>('mod')
  const [query, setQuery] = useState('')
  const [list, setList] = useState<ModList>()
  const [page, setPage] = useState<ModPage>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [listError, setListError] = useState<PublicError>()
  const [searchError, setSearchError] = useState<PublicError>()
  const [changeError, setChangeError] = useState<PublicError>()
  const [revisions, setRevisions] = useState({ list: 0, search: 0 })
  const [changing, setChanging] = useState<string>()
  const [expanded, setExpanded] = useState<string>()
  const [translations, setTranslations] = useState(new Map<string, { original: string; text: string }>())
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

  // Mods and shaders need Fabric; resource packs work on any version.
  const supported = kind === 'resourcepack' ? list !== undefined : list?.supported
  useEffect(() => {
    if (!supported) return
    let active = true
    const timer = setTimeout(() => {
      void invoke(() => bridge.search({ kind, version, query, offset: 0 })).then((result) => {
        if (!active) return
        if (result.ok) setPage(result.value)
        else setSearchError(result.error)
      })
    }, query ? 250 : 0)
    return () => { active = false; clearTimeout(timer) }
  }, [bridge, kind, version, query, supported, revisions.search])

  async function more() {
    const previous = page
    if (!previous || previous.next == null || loadingMore) return
    const offset = previous.next
    const generation = searchGeneration.current
    setLoadingMore(true)
    setSearchError(undefined)
    const result = await invoke(() => bridge.search({ kind, version, query, offset }))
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
    const result = await invoke(() => bridge.change({ kind, version, id: mod.id, action }))
    if (result.ok) setList(result.value)
    else setChangeError(result.error)
    setChanging(undefined)
  }

  function switchKind(next: CatalogKind) {
    if (next === kind) return
    searchGeneration.current++
    setKind(next)
    setExpanded(undefined)
    setPage(undefined)
    setSearchError(undefined)
    setChangeError(undefined)
    setLoadingMore(false)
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
  const own = kind === 'mod' ? list?.items : kind === 'shader' ? list?.shaders : list?.resourcepacks
  const installed = new Map(own?.map((mod) => [mod.id, mod]))
  const items = view === 'installed' ? own : page?.items
  useEffect(() => {
    if (!items?.length) return
    let active = true
    const sources = items.filter(({ description }) => description.trim() && description.length <= 512)
    async function translate() {
      for (let offset = 0; active && offset < sources.length; offset += MOD_PAGE_SIZE) {
        const batch = sources.slice(offset, offset + MOD_PAGE_SIZE)
        const result = await invoke(() => bridge.translations({
          field: 'summary', items: batch.map(({ id, description }) => ({ id, text: description })),
        }))
        if (!active || !result.ok || !result.value.length) continue
        const originals = new Map(batch.map(({ id, description }) => [id, description]))
        setTranslations((previous) => {
          const next = new Map(previous)
          for (const { id, text } of result.value) {
            const original = originals.get(id)
            if (original !== undefined) next.set(id, { original, text })
          }
          return next
        })
      }
    }
    void translate()
    return () => { active = false }
  }, [bridge, items])
  const unavailable = view === 'browse' && supported === false
  const busy = locked || Boolean(changing)
  return (
    <section className="workspace-page catalog" aria-label={t('nav.catalog')}>
      <header className="catalog-toolbar">
        <h1>{t('nav.catalog')}</h1>
        <span className="catalog-target" aria-label={kind === 'resourcepack' ? `Minecraft ${version}` : `Minecraft ${version}, Fabric`}>{kind === 'resourcepack' ? version : `${version} · Fabric`}</span>
        <div className="catalog-views">
          <IconButton label={t('catalog.mods')} aria-pressed={kind === 'mod'} onClick={() => switchKind('mod')}>
            <Puzzle size={18} aria-hidden />
          </IconButton>
          <IconButton label={t('catalog.shaders')} aria-pressed={kind === 'shader'} onClick={() => switchKind('shader')}>
            <Sparkles size={18} aria-hidden />
          </IconButton>
          <IconButton label={t('catalog.resourcepacks')} aria-pressed={kind === 'resourcepack'} onClick={() => switchKind('resourcepack')}>
            <Palette size={18} aria-hidden />
          </IconButton>
          <span className="catalog-divider" aria-hidden />
          <IconButton label={t('catalog.browse')} aria-pressed={view === 'browse'} onClick={() => { setView('browse'); setExpanded(undefined) }}>
            <Box size={18} aria-hidden />
          </IconButton>
          <IconButton label={t('catalog.installed')} aria-pressed={view === 'installed'} onClick={() => { setView('installed'); setExpanded(undefined) }}>
            <HardDrive size={18} aria-hidden />
          </IconButton>
        </div>
      </header>
      {view === 'browse' && supported && (
        <label className="catalog-search">
          <Search size={17} aria-hidden />
          <input type="search" aria-label={t(SEARCH[kind])} placeholder={t(SEARCH[kind])} maxLength={120} value={query} onChange={(event) => {
            searchGeneration.current++
            setQuery(event.target.value)
            setExpanded(undefined)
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
        : items?.length === 0 && !error ? <p className="workspace-state">{t(EMPTY[view][kind])}</p>
        : null}
      {items && items.length > 0 && (
        <ul className="workspace-panel catalog-list" aria-label={t(view === 'browse' ? 'catalog.browse' : 'catalog.installed')}>
          {items.map((mod) => {
            const local = installed.get(mod.id)
            const translation = translations.get(mod.id)
            const open = expanded === mod.id
            const detailsId = `catalog-project-${mod.id}`
            return (
              <li key={mod.id} className="catalog-row" data-disabled={local && !local.enabled ? true : undefined}>
                <ModIcon mod={mod} />
                <div className="catalog-details">
                  <strong>{mod.title}</strong>
                  {view === 'installed' && local && <small className="catalog-version">{local.version}</small>}
                  <p>{translation?.original === mod.description ? translation.text : mod.description}</p>
                </div>
                {!open && <span className="catalog-downloads" title={t('catalog.downloads', { count: whole.format(mod.downloads) })}>
                  <Download size={13} aria-hidden />
                  <span aria-hidden>{downloads.format(mod.downloads)}</span>
                  <span className="sr-only">{t('catalog.downloads', { count: whole.format(mod.downloads) })}</span>
                </span>}
                <div className="catalog-actions" aria-live="polite">
                  <IconButton
                    label={t(open ? 'catalog.collapse' : 'catalog.expand', { name: mod.title })}
                    aria-expanded={open}
                    aria-controls={detailsId}
                    onClick={() => setExpanded(open ? undefined : mod.id)}
                  ><ChevronDown size={17} aria-hidden /></IconButton>
                  {changing === mod.id ? (
                    <StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.working', { name: mod.title })} />
                  ) : view === 'installed' && local ? (
                    <>
                      {kind === 'mod' && (
                        <IconButton label={t(local.enabled ? 'catalog.disable' : 'catalog.enable', { name: mod.title })} disabled={busy} onClick={() => void change(mod, local.enabled ? 'disable' : 'enable')}>
                          <Power size={17} aria-hidden data-enabled={local.enabled} />
                        </IconButton>
                      )}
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
                <div id={detailsId} className="catalog-project" hidden={!open}>
                  {open && <Suspense fallback={<StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.loadingDetails')} />}>
                    <CatalogProjectDetails key={`${version}:${kind}:${mod.id}`} bridge={bridge} id={mod.id} kind={kind} version={version} />
                  </Suspense>}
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
