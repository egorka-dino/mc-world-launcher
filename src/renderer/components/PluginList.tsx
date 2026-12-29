import { Suspense, lazy, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowUpToLine, Check, LoaderCircle, Plus, Power } from 'lucide-react'
import type { LauncherBridge } from '@shared/ipc'
import type { McWorldPlugin, PluginKind } from '@shared/plugins'
import { updateOf } from '../hooks/usePlugins'
import { t } from '../i18n/t'
import { CatalogRow } from './CatalogParts'
import { StatusIcon } from './Status'
import { IconButton } from './ui/Button'

const PluginPage = lazy(() => import('../screens/PluginPage'))

export const pluginPage = (plugin: McWorldPlugin | undefined): ReactNode => plugin && (
  <Suspense fallback={<StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.loadingDetails')} />}><PluginPage plugin={plugin} /></Suspense>
)

export function PluginUpdate({ name, version, disabled, onClick }: { name: string; version: string; disabled: boolean; onClick(): void }) {
  return (
    <IconButton label={t('plugins.update', { name, version })} disabled={disabled} onClick={onClick}>
      <ArrowUpToLine size={17} className="text-accent" aria-hidden />
    </IconButton>
  )
}

/** The catalog of MC World: what suits this Minecraft and this place. */
export function PluginList({ bridge, plugins, kind, version, installed, changing, busy, onInstall, onEnable }: {
  bridge: LauncherBridge['mods']
  plugins: McWorldPlugin[]
  kind: PluginKind
  version: string
  installed: ReadonlyMap<string | null, { version: string; enabled: boolean }>
  changing: string | undefined
  busy: boolean
  /** Also brings the newest version. */
  onInstall(plugin: McWorldPlugin): void
  onEnable(plugin: McWorldPlugin): void
}) {
  const [expanded, setExpanded] = useState<string>()
  if (!plugins.length) return <p className="workspace-state">{t('plugins.empty')}</p>
  return (
    <ul className="workspace-panel catalog-list" aria-label={t('plugins.title')}>
      {plugins.map((plugin) => {
        const { id, name, versions } = plugin, local = installed.get(id), update = updateOf(plugin, local)
        return (
          <CatalogRow
            key={id}
            bridge={bridge}
            mod={{ id: null, title: name, icon: plugin.icon }}
            page={pluginPage(plugin)}
            kind={kind}
            version={version}
            installedVersion={versions[0]!.version}
            about={plugin.summary}
            badges={<>
              {plugin.stage === 'experimental' && <span className="catalog-tag">{t('plugins.experimental')}</span>}
              {kind !== 'mod' && plugin.side === 'both' && <span className="catalog-tag">{t('plugins.friends')}</span>}
            </>}
            disabled={local?.enabled === false}
            open={expanded === id}
            onToggle={() => setExpanded(expanded === id ? undefined : id)}
          >
            {changing === id ? <StatusIcon icon={LoaderCircle} spin tone="busy" label={t('catalog.working', { name })} />
              : !local ? <IconButton label={t('catalog.install', { name })} disabled={busy} onClick={() => onInstall(plugin)}><Plus size={17} aria-hidden /></IconButton>
              : update ? <PluginUpdate name={name} version={update} disabled={busy} onClick={() => onInstall(plugin)} />
              : local.enabled ? <StatusIcon icon={Check} tone="ok" size={17} className="addon-mark" label={t('catalog.installedMod', { name })} />
              : <IconButton label={t('catalog.enable', { name })} disabled={busy} onClick={() => onEnable(plugin)}><Power size={17} aria-hidden /></IconButton>}
          </CatalogRow>
        )
      })}
    </ul>
  )
}
