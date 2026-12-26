import { useEffect, useState } from 'react'
import { Box, Check, HardDrive, LoaderCircle, Palette, Plus, Power, Puzzle, RotateCw, Sparkles, Trash2 } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import type { CatalogKind, CatalogMod, ModChange, ModList } from '@shared/mods'
import { invoke } from '../bridge'
import { CatalogMore, CatalogRow, CatalogSearch } from '../components/CatalogParts'
import { StatusIcon } from '../components/Status'
import { IconButton } from '../components/ui/Button'
import { useCatalogSearch, useTranslations } from '../hooks/useCatalog'
import { errorCopy, t } from '../i18n/t'

const SEARCH = { mod: 'catalog.search', shader: 'catalog.searchShaders', resourcepack: 'catalog.searchResourcepacks' } as const
const EMPTY = {
  browse: { mod: 'catalog.noResults', shader: 'catalog.noShaders', resourcepack: 'catalog.noResourcepacks' },
  installed: { mod: 'catalog.noInstalled', shader: 'catalog.noInstalledShaders', resourcepack: 'catalog.noInstalledResourcepacks' },
} as const

export function CatalogScreen({ bridge, version, locked }: { bridge: LauncherBridge['mods']; version: string; locked: boolean }) {
  const [view, setView] = useState<'browse' | 'installed'>('browse')
  const [kind, setKind] = useState<CatalogKind>('mod')
  const [list, setList] = useState<ModList>()
  const [listError, setListError] = useState<PublicError>()
  const [changeError, setChangeError] = useState<PublicError>()
  const [revision, setRevision] = useState(0)
  const [changing, setChanging] = useState<string>()
  const [expanded, setExpanded] = useState<string>()

  useEffect(() => {
    let active = true
    void invoke(() => bridge.list(version)).then((result) => {
      if (!active) return
      if (result.ok) setList(result.value)
      else setListError(result.error)
    })
    return () => { active = false }
  }, [bridge, version, revision])

  // Mods and shaders need Fabric; resource packs work on any version.
  const supported = kind === 'resourcepack' ? list !== undefined : list?.supported
  const search = useCatalogSearch(bridge, kind, version, supported === true)
  const { page } = search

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
    search.reset()
    setKind(next)
    setExpanded(undefined)
    setChangeError(undefined)
  }

  function retry() {
    if (listError) {
      setListError(undefined)
      setRevision((previous) => previous + 1)
    } else search.retry()
  }

  const error = listError ?? (view === 'browse' ? search.error : undefined)
  const own = kind === 'mod' ? list?.items : kind === 'shader' ? list?.shaders : list?.resourcepacks
  const installed = new Map(own?.map((mod) => [mod.id, mod]))
  const items = view === 'installed' ? own : page?.items
  const about = useTranslations(bridge, items)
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
        <CatalogSearch label={t(SEARCH[kind])} value={search.query} onChange={(query) => { setExpanded(undefined); search.setQuery(query) }} />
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
            return (
              <CatalogRow
                key={mod.id}
                bridge={bridge}
                mod={mod}
                kind={kind}
                version={version}
                installedVersion={view === 'installed' ? local?.version : undefined}
                about={about(mod)}
                disabled={local?.enabled === false}
                open={expanded === mod.id}
                onToggle={() => setExpanded(expanded === mod.id ? undefined : mod.id)}
              >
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
              </CatalogRow>
            )
          })}
        </ul>
      )}
      {view === 'browse' && page?.next != null && !error && <CatalogMore busy={search.loadingMore} onClick={() => void search.more()} />}
    </section>
  )
}
