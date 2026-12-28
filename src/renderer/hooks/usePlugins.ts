import { useEffect, useState } from 'react'
import type { LauncherBridge } from '@shared/ipc'
import { isPluginKind } from '@shared/plugins'
import type { McWorldPlugin } from '@shared/plugins'
import type { SourceKind } from '@shared/mods'
import { invoke } from '../bridge'

/** The MC World catalog for this place. null — it is not for this player, or nobody knows yet: nothing is shown then. */
export function usePlugins(bridge: LauncherBridge, kind: SourceKind, version: string): McWorldPlugin[] | null {
  const place = `${kind} ${version}`
  const [found, setFound] = useState<{ place: string; plugins: McWorldPlugin[] | null }>()
  useEffect(() => {
    if (!isPluginKind(kind)) return
    let latest = 0
    const ask = () => {
      const mine = ++latest
      void invoke(() => bridge.plugins.list(kind, version)).then((result) => {
        if (mine === latest) setFound({ place, plugins: result.ok ? result.value : null })
      })
    }
    ask()
    // Another account may see another catalog.
    const off = bridge.on.sessionChanged(ask)
    window.addEventListener('online', ask)
    return () => { latest = -1; off(); window.removeEventListener('online', ask) }
  }, [bridge, kind, version, place])
  return found?.place === place ? found.plugins : null
}

/** There is a version other than the installed one: a published version never changes, and a newer one comes first. */
export const updateOf = (plugin: McWorldPlugin | undefined, installed: { version: string } | undefined): string | null =>
  plugin && installed && plugin.versions[0]!.version !== installed.version ? plugin.versions[0]!.version : null
