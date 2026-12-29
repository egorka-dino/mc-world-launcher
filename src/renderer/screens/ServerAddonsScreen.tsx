import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpToLine, Check, CircleAlert, FileCog, FolderOpen, History, LoaderCircle, Lock, Plus, RotateCw, SlidersHorizontal, Trash2, TriangleAlert } from 'lucide-react'
import { addonKind } from '@shared/addons'
import type { AddonChange, AddonFileResult, AddonMismatch, AddonUpdates, ServerAddon } from '@shared/addons'
import type { PublicError } from '@shared/errors'
import { softwareOf } from '@shared/friends'
import type { HostedServerState } from '@shared/friends'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { invoke } from '../bridge'
import { CatalogMore, CatalogRow, CatalogSearch, PinButton } from '../components/CatalogParts'
import { ErrorLine } from '../components/ErrorLine'
import { typeLabel } from '../components/HostedServerDialog'
import { StatusIcon } from '../components/Status'
import { Button, IconButton } from '../components/ui/Button'
import { Overlay } from '../components/ui/Overlay'
import { gamesText } from '../components/SkippedMods'
import { PluginList, PluginUpdate, pluginPage } from '../components/PluginList'
import { useCatalogSearch, useTranslations } from '../hooks/useCatalog'
import { updateOf, usePlugins } from '../hooks/usePlugins'
import logo from '../assets/logo.png'
import { errorCopy, t } from '../i18n/t'

const ConfigsScreen = lazy(() => import('./ConfigsScreen'))

const when = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

/** The same row before and after it is turned off, so the switch keeps the focus. */
function rowKeys(items: readonly ServerAddon[]): string[] {
  const seen = new Set<string>()
  return items.map(({ file }) => {
    const base = file.replace(/(?:\.\d+)?\.disabled$/, ''), key = seen.has(base) ? file : base
    seen.add(key)
    return key
  })
}

/** The plugins (Paper) or mods (Fabric) of one own server. */
export function ServerAddonsScreen({ bridge, server, onBack }: { bridge: LauncherBridge; server: HostedServerState; onBack(): void }) {
  const kind = addonKind(server) ?? 'plugin', { version } = server.config, { count, restart, busy, culprit, updateWaits, updateError } = server.addons!
  const [chosen, setView] = useState<'installed' | 'browse' | 'mcworld'>('installed')
  const [list, setList] = useState<ServerAddon[]>()
  const [listError, setListError] = useState<PublicError>()
  const [changeError, setChangeError] = useState<PublicError>()
  const [changing, setChanging] = useState<string>()
  /** The chosen file is for another Minecraft. */
  const [ask, setAsk] = useState<AddonMismatch>()
  const [updates, setUpdates] = useState<AddonUpdates>()
  /** What could not be updated together with the rest. */
  const [kept, setKept] = useState<string[]>([])
  const [goingBack, setGoingBack] = useState(false)
  const [expanded, setExpanded] = useState<string>()
  const [revision, setRevision] = useState(0)
  /** Whose settings are open; `owner` null — those that nobody knows the owner of. */
  const [configs, setConfigs] = useState<{ owner: { key: string; title: string } | null }>()
  const target = useMemo(() => ({ kind: 'server' as const, id: server.id }), [server.id])
  const installedTab = useRef<HTMLButtonElement>(null)
  const plugins = usePlugins(bridge, kind, version), pluginOf = new Map(plugins?.map((plugin) => [plugin.id, plugin]))
  // The catalog may go away while it is open.
  const view = chosen === 'mcworld' && !plugins ? 'browse' : chosen
  const search = useCatalogSearch(bridge.mods, kind, version, view === 'browse')

  // The list is on the disk: a restart, the site or the owner may have changed it.
  useEffect(() => {
    let active = true
    void invoke(() => bridge.friends.addons(server.id)).then((result) => {
      if (!active) return
      if (result.ok) {
        setList(result.value)
        setListError(undefined)
      } else setListError(result.error)
    })
    return () => { active = false }
  }, [bridge, server.id, server.status, count, restart, busy, revision])

  useEffect(() => {
    if (busy) return
    let active = true
    void invoke(() => bridge.friends.addonUpdates(server.id)).then((result) => { if (active && result.ok) setUpdates(result.value) })
    return () => { active = false }
  }, [bridge, server.id, server.status, count, busy, updateWaits])

  const aboutInstalled = useTranslations(bridge.mods, useProjects(list))
  const aboutFound = useTranslations(bridge.mods, search.page?.items)
  const working = busy || changing !== undefined

  async function run(key: string, action: () => Promise<IpcResult<ServerAddon[] | null>>) {
    if (working) return
    setChanging(key)
    setChangeError(undefined)
    setKept([])
    const result = await invoke(action)
    if (!result.ok) setChangeError(result.error)
    else if (result.value) setList(result.value)
    setChanging(undefined)
    return result.ok
  }
  const change = (key: string, request: AddonChange) => run(key, () => bridge.friends.addonChange(server.id, request))

  const updateAll = () => run('all', async () => {
    const result = await bridge.friends.renewAddons(server.id)
    if (!result.ok) return result
    setKept(result.value.kept)
    return { ok: true, value: result.value.list }
  })

  /** A file of the owner: it is added, or there is a question about it. */
  async function addFile(action: () => Promise<IpcResult<AddonFileResult | null>>) {
    setAsk(undefined)
    let question: AddonMismatch | undefined
    const added = await run('file', async () => {
      const result = await action()
      if (!result.ok || !result.value) return result as IpcResult<null>
      if ('list' in result.value) return { ok: true, value: result.value.list }
      question = result.value.ask
      return { ok: true, value: null }
    })
    if (question) setAsk(question)
    else if (added) show('installed')
  }
  async function installBetter(project: string) {
    setAsk(undefined)
    if (await change('file', { action: 'install', project })) show('installed')
  }

  function show(next: typeof chosen) {
    setView(next)
    setExpanded(undefined)
    setChangeError(undefined)
  }

  const error = view === 'installed' ? listError : view === 'browse' ? search.error : undefined
  const found = search.page?.items
  const items = view === 'installed' ? list : view === 'browse' ? found : []
  const keys = rowKeys(list ?? [])
  const installed = new Map(list?.map((addon) => [addon.id, addon]))
  const stopped = server.status === 'stopped' || server.status === 'error', copyDate = updates?.copy ? when.format(new Date(updates.copy)) : null
  const banner = (restart || updateWaits) && (
    <div className="addon-restart" role="status">
      <span>{t(updateWaits ? 'addons.updateWaits' : 'addons.restart')}</span>
      <Button variant="primary" disabled={working} onClick={async () => {
        setChangeError(undefined)
        const result = await invoke(() => bridge.friends.restart(server.id))
        if (!result.ok) setChangeError(result.error)
      }}>{t('addons.restartNow')}</Button>
    </div>
  )
  if (configs) return (
    <Suspense fallback={<div className="workspace-page"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('configs.loading')} /></div>}>
      <ConfigsScreen
        key={configs.owner?.key ?? ''}
        bridge={bridge.configs}
        target={target}
        owner={configs.owner}
        empty={t(kind === 'plugin' ? 'configs.emptyPlugin' : 'configs.emptyServerMod')}
        saved={t('configs.saved')}
        banner={<>{banner}<ErrorLine error={changeError} /></>}
        onOthers={() => setConfigs({ owner: null })}
        onBack={() => setConfigs(undefined)}
      />
    </Suspense>
  )
  return (
    <section className="workspace-page catalog" aria-labelledby="server-addons">
      <header className="catalog-toolbar">
        <IconButton label={t('addons.back')} autoFocus onClick={onBack}><ArrowLeft size={18} aria-hidden /></IconButton>
        <div className="min-w-0 flex-1">
          <h1 id="server-addons">{t(kind === 'plugin' ? 'addons.plugins' : 'addons.mods')}</h1>
          <p className="truncate text-[13px] text-text-soft">{server.name} · {version} {typeLabel[softwareOf(server)]}</p>
        </div>
        {copyDate && (changing === 'back' ? <StatusIcon icon={LoaderCircle} spin tone="busy" label={t('addons.working')} /> : (
          <IconButton label={t(stopped ? 'addons.copy' : 'addons.copyStop', { date: copyDate })} disabled={working || !stopped} onClick={() => setGoingBack(true)}><History size={18} aria-hidden /></IconButton>
        ))}
      </header>
      {banner}
      {goingBack && copyDate && (
        <Overlay aria-label={t('addons.copyConfirm', { date: copyDate })} className="w-[420px]" onDismiss={() => setGoingBack(false)}>
          <div className="space-y-4 p-5">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold">{t('addons.copyConfirm', { date: copyDate })}</h2>
              <p className="text-sm text-text-soft">{t('addons.copyNow')}</p>
            </div>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setGoingBack(false)}>{t('friends.cancel')}</Button>
              <Button variant="primary" onClick={() => { setGoingBack(false); void run('back', () => bridge.friends.restoreCopy(server.id)) }}>{t('addons.copyAction')}</Button>
            </div>
          </div>
        </Overlay>
      )}
      {ask && <WrongGameDialog ask={ask} onBetter={(project) => void installBetter(project)} onAnyway={() => void addFile(() => bridge.friends.addonFileAnyway(server.id))} onCancel={() => setAsk(undefined)} />}
      <div className="addon-tabs">
        <Button ref={installedTab} aria-pressed={view === 'installed'} onClick={() => show('installed')}>{t('addons.installed')}</Button>
        <Button aria-pressed={view === 'browse'} onClick={() => show('browse')}>{t('addons.browse')}</Button>
        {plugins && <Button aria-pressed={view === 'mcworld'} onClick={() => show('mcworld')}><img src={logo} alt="" className="plugin-logo" />{t('plugins.title')}</Button>}
        <div className="ml-auto flex gap-2">
          {view === 'installed' && !updateWaits && (changing === 'all' || (updates && updates.titles.length > 0)) && (
            <Button variant="primary" title={updates?.titles.join(', ')} disabled={working} onClick={() => void updateAll()}>
              {changing === 'all' ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <ArrowUpToLine size={16} aria-hidden />}
              {t('addons.updateAll')}
            </Button>
          )}
          <Button title={t('addons.fileHint')} disabled={working} onClick={() => void addFile(() => bridge.friends.addonFile(server.id))}>
            {changing === 'file' ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <Plus size={16} aria-hidden />}
            {t('addons.file')}
          </Button>
        </div>
      </div>
      {view === 'browse' && <CatalogSearch label={t('addons.search')} value={search.query} onChange={(query) => { setExpanded(undefined); search.setQuery(query) }} />}
      <ErrorLine error={changeError ?? updateError} />
      {kept.length > 0 && <p className="mb-2 text-sm text-text-soft" role="status">{t('addons.kept', { names: kept.join(', ') })}</p>}
      {error && (
        <div className="catalog-error" role="alert">
          {errorCopy(error).title}
          <IconButton label={t('action.retry')} onClick={() => (view === 'installed' ? setRevision((n) => n + 1) : search.retry())}><RotateCw size={17} aria-hidden /></IconButton>
        </div>
      )}
      {!items && !error && <div className="workspace-state" role="status"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('addons.loading')} /></div>}
      {view !== 'mcworld' && items?.length === 0 && !error && (
        <p className="workspace-state">{t(view === 'browse' ? 'addons.nothing' : kind === 'plugin' ? 'addons.noPlugins' : 'addons.noMods')}</p>
      )}
      {view === 'mcworld' && plugins && (
        <PluginList
          bridge={bridge.mods} plugins={plugins} kind={kind} version={version} installed={installed} changing={changing} busy={working || !list}
          onInstall={({ id }) => void change(id, { action: 'install', project: id })}
          onEnable={({ id }) => { const local = installed.get(id); if (local) void change(id, { action: 'enable', file: local.file }) }}
        />
      )}
      {view === 'installed' && list && list.length > 0 && (
        <ul className="workspace-panel catalog-list" aria-label={t('addons.installed')}>
          {list.map((addon, index) => {
            const key = keys[index]!, { title, file, source } = addon, plugin = source === 'mcworld' ? pluginOf.get(addon.id!) : undefined, update = updateOf(plugin, addon)
            return (
              <CatalogRow
                key={key}
                bridge={bridge.mods}
                page={pluginPage(plugin)}
                mod={source === 'launcher' || source === 'mcworld' ? { id: null, title, icon: plugin?.icon ?? null } : { id: addon.id, title, icon: addon.icon }}
                kind={kind}
                version={version}
                installedVersion={addon.version}
                about={source === 'launcher' ? t('addons.launcherAbout') : aboutInstalled(addon)}
                disabled={!addon.enabled}
                open={expanded === key}
                onToggle={() => setExpanded(expanded === key ? undefined : key)}
                badges={<>
                  {addon.friends && <span className="catalog-tag">{t(source === 'mcworld' ? 'plugins.friends' : 'addons.friends')}</span>}
                  {culprit?.file === file && <StatusIcon icon={CircleAlert} tone="error" label={errorCopy(server.error!).title} />}
                  {addon.missing.length > 0 && <StatusIcon icon={TriangleAlert} tone="warn" label={t('addons.missing', { names: addon.missing.join(', ') })} />}
                </>}
              >
                {changing === key && <StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.working', { name: title })} />}
                {source === 'launcher' ? <StatusIcon icon={Lock} tone="idle" size={17} className="addon-mark" label={t('addons.launcher')} /> : (
                  <>
                    {update && <PluginUpdate name={title} version={update} disabled={working} onClick={() => void change(key, { action: 'install', project: addon.id! })} />}
                    {addon.pinned !== undefined && <PinButton name={title} pinned={addon.pinned} disabled={working} onClick={() => void change(key, { action: addon.pinned ? 'unpin' : 'pin', file })} />}
                    <IconButton label={t('configs.open', { name: title })} onClick={() => setConfigs({ owner: { key: file, title } })}><SlidersHorizontal size={17} aria-hidden /></IconButton>
                    <input
                      type="checkbox"
                      role="switch"
                      className="addon-switch"
                      aria-label={t('addons.toggle', { name: title })}
                      aria-disabled={working}
                      checked={addon.enabled}
                      onChange={() => void change(key, { action: addon.enabled ? 'disable' : 'enable', file })}
                    />
                    {source === 'own' ? <StatusIcon icon={FolderOpen} tone="idle" size={17} className="addon-mark" label={t('addons.own')} /> : (
                      <IconButton label={t('catalog.remove', { name: title })} disabled={working} onClick={async () => {
                        // The row goes away with the button.
                        if (await change(key, { action: 'remove', file })) installedTab.current?.focus()
                      }}><Trash2 size={17} aria-hidden /></IconButton>
                    )}
                  </>
                )}
              </CatalogRow>
            )
          })}
        </ul>
      )}
      {view === 'installed' && list && (
        <Button variant="ghost" className="mt-2" onClick={() => setConfigs({ owner: null })}><FileCog size={16} aria-hidden />{t('configs.others')}</Button>
      )}
      {view === 'browse' && found && found.length > 0 && (
        <ul className="workspace-panel catalog-list" aria-label={t('addons.browse')}>
          {found.map((mod) => (
            <CatalogRow
              key={mod.id}
              bridge={bridge.mods}
              mod={mod}
              kind={kind}
              version={version}
              about={aboutFound(mod)}
              disabled={false}
              open={expanded === mod.id}
              onToggle={() => setExpanded(expanded === mod.id ? undefined : mod.id)}
              badges={mod.friends && <span className="catalog-tag">{t('addons.friends')}</span>}
            >
              {changing === mod.id ? <StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.working', { name: mod.title })} />
                : installed.has(mod.id) ? <StatusIcon icon={Check} tone="ok" size={17} className="addon-mark" label={t('addons.installedOne')} />
                : (
                  <Button className="addon-install" title={t('catalog.install', { name: mod.title })} aria-label={t('catalog.install', { name: mod.title })} disabled={working || !list} onClick={() => void change(mod.id, { action: 'install', project: mod.id })}>
                    <Plus size={16} aria-hidden /><span>{t('addons.install')}</span>
                  </Button>
                )}
            </CatalogRow>
          ))}
        </ul>
      )}
      {view === 'browse' && search.page?.next != null && !error && <CatalogMore busy={search.loadingMore} onClick={() => void search.more()} />}
    </section>
  )
}

/** The file is for another Minecraft than the server. */
function WrongGameDialog({ ask, onBetter, onAnyway, onCancel }: { ask: AddonMismatch; onBetter(project: string): void; onAnyway(): void; onCancel(): void }) {
  const { title, kind, version, games, better } = ask, text = games.length ? t(kind === 'plugin' ? 'addons.wrongPlugin' : 'addons.wrongMod', { games: gamesText(games), version }) : t('addons.wrongUnknown', { name: title, version })
  return (
    <Overlay aria-label={text} className="w-[500px]" onDismiss={onCancel}>
      <div className="space-y-4 p-5">
        <div className="flex items-start gap-3">
          <TriangleAlert size={20} aria-hidden className="mt-1 shrink-0 text-accent-3" />
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">{text}</h2>
            {games.length > 0 && <p className="truncate text-sm text-text-soft" title={title}>{title}</p>}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button onClick={onCancel}>{t('friends.cancel')}</Button>
          <Button onClick={onAnyway}>{t('addons.anyway')}</Button>
          {better && <Button variant="primary" title={t('addons.betterHint', { better: better.version })} onClick={() => onBetter(better.project)}>{t('addons.better', { version })}</Button>}
        </div>
      </div>
    </Overlay>
  )
}

/** Only projects of Modrinth have a translation, and the same list must stay the same object. */
function useProjects(list: ServerAddon[] | undefined) {
  const [projects, setProjects] = useState<{ from: ServerAddon[]; items: { id: string; description: string }[] }>()
  if (list && projects?.from !== list) setProjects({ from: list, items: list.flatMap(({ id, description, source }) => (id && source === 'modrinth' ? [{ id, description }] : [])) })
  return projects?.items
}
