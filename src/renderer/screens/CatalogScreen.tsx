import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import { ArrowRightLeft, Box, Check, FileCog, HardDrive, LoaderCircle, Palette, Plus, Power, Puzzle, RotateCw, SlidersHorizontal, Sparkles, Trash2 } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import { pluginSlug } from '@shared/mods'
import type { CatalogKind, CatalogMod, ModChange, ModList } from '@shared/mods'
import { invoke } from '../bridge'
import { CatalogMore, CatalogRow, CatalogSearch, PinButton } from '../components/CatalogParts'
import { StatusIcon } from '../components/Status'
import { Button, IconButton } from '../components/ui/Button'
import { PluginList, PluginUpdate, pluginPage } from '../components/PluginList'
import { useCatalogSearch, useTranslations } from '../hooks/useCatalog'
import { updateOf, usePlugins } from '../hooks/usePlugins'
import logo from '../assets/logo.png'
import { errorCopy, t } from '../i18n/t'

const ConfigsScreen = lazy(() => import('./ConfigsScreen'))
const SEARCH = { mod: 'catalog.search', shader: 'catalog.searchShaders', resourcepack: 'catalog.searchResourcepacks' } as const
const EMPTY = {
  browse: { mod: 'catalog.noResults', shader: 'catalog.noShaders', resourcepack: 'catalog.noResourcepacks' },
  installed: { mod: 'catalog.noInstalled', shader: 'catalog.noInstalledShaders', resourcepack: 'catalog.noInstalledResourcepacks' },
} as const

export function CatalogScreen({ bridge: launcher, version, locked, moveFrom, moved, onMove, onChanged }: {
  bridge: LauncherBridge
  version: string
  locked: boolean
  /** Another version has mods that are not here. */
  moveFrom?: string | undefined
  /** Changes when mods have been moved here. */
  moved?: number
  onMove?(from: string): void
  onChanged?(): void
}) {
  const bridge = launcher.mods
  const [chosen, setView] = useState<'browse' | 'mcworld' | 'installed'>('browse')
  const [kind, setKind] = useState<CatalogKind>('mod')
  const [list, setList] = useState<ModList>()
  const [listError, setListError] = useState<PublicError>()
  const [changeError, setChangeError] = useState<PublicError>()
  const [revision, setRevision] = useState(0)
  const [changing, setChanging] = useState<string>()
  const [expanded, setExpanded] = useState<string>()
  /** Whose settings are open; `owner` null — those that nobody knows the owner of. */
  const [configs, setConfigs] = useState<{ owner: { key: string; title: string } | null }>()
  const target = useMemo(() => ({ kind: 'game' as const, version }), [version])

  // The start of a game may update the mods.
  useEffect(() => {
    let active = true
    void invoke(() => bridge.list(version)).then((result) => {
      if (!active) return
      if (result.ok) setList(result.value)
      else setListError(result.error)
    })
    return () => { active = false }
  }, [bridge, version, locked, revision, moved])

  // Mods and shaders need Fabric; resource packs work on any version.
  const supported = kind === 'resourcepack' ? list !== undefined : list?.supported
  const search = useCatalogSearch(bridge, kind, version, supported === true)
  const { page } = search
  const catalog = usePlugins(launcher, kind, version), plugins = supported ? catalog : null
  const pluginOf = new Map(plugins?.map((plugin) => [plugin.id, plugin]))
  // The catalog may go away while it is open.
  const view = chosen === 'mcworld' && !plugins ? 'browse' : chosen

  async function change(mod: Pick<CatalogMod, 'id'>, action: ModChange['action']) {
    setChanging(mod.id)
    setChangeError(undefined)
    const result = await invoke(() => bridge.change({ kind, version, id: mod.id, action }))
    if (result.ok) setList(result.value)
    else setChangeError(result.error)
    setChanging(undefined)
    onChanged?.()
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
  const items = view === 'installed' ? own : view === 'browse' ? page?.items : undefined
  const about = useTranslations(bridge, items)
  const unavailable = view === 'browse' && supported === false
  const busy = locked || Boolean(changing)
  if (configs) return (
    <Suspense fallback={<div className="workspace-page"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('configs.loading')} /></div>}>
      <ConfigsScreen
        key={configs.owner?.key ?? ''}
        bridge={launcher.configs}
        target={target}
        owner={configs.owner}
        empty={t('configs.emptyMod')}
        saved={t(locked ? 'configs.savedLater' : 'configs.saved')}
        onOthers={() => setConfigs({ owner: null })}
        onBack={() => setConfigs(undefined)}
      />
    </Suspense>
  )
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
          {plugins && (
            <IconButton label={t('plugins.title')} aria-pressed={view === 'mcworld'} onClick={() => { setView('mcworld'); setExpanded(undefined) }}>
              <img src={logo} alt="" className="plugin-logo" />
            </IconButton>
          )}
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
      {view === 'mcworld' && plugins && kind === 'mod' && (
        <PluginList
          bridge={bridge} plugins={plugins} kind={kind} version={version} installed={installed} changing={changing} busy={busy || !list}
          onInstall={(plugin) => void change(plugin, 'install')} onEnable={(plugin) => void change(plugin, 'enable')}
        />
      )}
      {view === 'mcworld' ? null : unavailable ? <p className="workspace-state">{t('catalog.unsupported')}</p>
        : !items && !error ? <div className="workspace-state" role="status"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.loading')} /></div>
        : items?.length === 0 && !error ? <p className="workspace-state">{t(EMPTY[view][kind])}</p>
        : null}
      {items && items.length > 0 && (
        <ul className="workspace-panel catalog-list" aria-label={t(view === 'browse' ? 'catalog.browse' : 'catalog.installed')}>
          {items.map((mod) => {
            const local = installed.get(mod.id), plugin = pluginOf.get(mod.id), update = view === 'installed' ? updateOf(plugin, local) : null
            return (
              <CatalogRow
                key={mod.id}
                bridge={bridge}
                mod={pluginSlug(mod.id) === null ? mod : { id: null, title: mod.title, icon: plugin?.icon ?? null }}
                page={pluginPage(plugin)}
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
                    {update && <PluginUpdate name={mod.title} version={update} disabled={busy} onClick={() => void change(mod, 'install')} />}
                    {kind === 'mod' && local.pinned !== undefined && <PinButton name={mod.title} pinned={local.pinned} disabled={busy} onClick={() => void change(mod, local.pinned ? 'unpin' : 'pin')} />}
                    {kind === 'mod' && (
                      <IconButton label={t('configs.open', { name: mod.title })} onClick={() => setConfigs({ owner: { key: mod.id, title: mod.title } })}>
                        <SlidersHorizontal size={17} aria-hidden />
                      </IconButton>
                    )}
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
      {view === 'installed' && kind === 'mod' && list && (
        <div className="mt-2 flex flex-wrap gap-2">
          {moveFrom && onMove && <Button disabled={busy} onClick={() => onMove(moveFrom)}><ArrowRightLeft size={16} aria-hidden />{t('move.open', { from: moveFrom })}</Button>}
          <Button variant="ghost" onClick={() => setConfigs({ owner: null })}><FileCog size={16} aria-hidden />{t('configs.others')}</Button>
        </div>
      )}
      {view === 'browse' && page?.next != null && !error && <CatalogMore busy={search.loadingMore} onClick={() => void search.more()} />}
    </section>
  )
}
