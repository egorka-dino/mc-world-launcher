import { LauncherError, isLauncherError } from '@shared/errors'
import { pluginId } from '@shared/mods'
import { PLUGINS_FEATURE, versionsFor } from '@shared/plugins'
import type { McWorldPlugin, Plugin, PluginFile, PluginKind, PluginVersion } from '@shared/plugins'
import type { Logger, McWorldPluginsApi, Transfer } from '../ports'
import type { McWorldAccounts } from './McWorldAccounts'

/** `details` of a refusal that says nothing about the plugin: nobody is signed in, so nobody has asked. */
export const NOT_ASKED = 'not signed in to MC World'

/**
 * The MC World catalog. Only the site decides who sees it, and it is asked every time; without a sign-in, the feature or an answer there
 * is no catalog. What is installed does not depend on it.
 */
export class PluginService {
  constructor(private readonly d: {
    accounts: Pick<McWorldAccounts, 'signedIn' | 'forSelected'> | undefined
    api: McWorldPluginsApi | undefined
    download(file: PluginFile, destination: string, transfer?: Transfer): Promise<string>
    logger: Logger
  }) {}

  /** null — there is nothing to show, not even a reason. */
  async list(place: { kind: PluginKind; version: string }): Promise<McWorldPlugin[] | null> {
    const { accounts, api, logger } = this.d, id = accounts?.signedIn?.id
    if (!accounts || !api || !id) return null
    try {
      return await accounts.forSelected(id, async (token) => {
        if (!(await api.features(token)).includes(PLUGINS_FEATURE)) return null
        const plugins = await api.plugins(token, { minecraft: place.version, side: place.kind === 'mod' ? 'client' : 'server' })
        return plugins.flatMap((plugin): McWorldPlugin[] => {
          const versions = versionsFor(plugin, place)
          if (!versions.length) return []
          const { slug, name, summary, description, side, icon, cover, gallery, repository, license, requirements, stage } = plugin
          return [{
            id: pluginId(slug), name, summary, description, side, icon, cover, gallery, repository, license, requirements, stage,
            versions: versions.map(({ version, publishedAt, changelog }) => ({ version, publishedAt, changelog })),
          }]
        })
      })
    } catch (e) {
      logger.info('no MC World plugins', { code: isLauncherError(e) ? e.code : 'INTERNAL' })
      return null
    }
  }

  async find(slug: string, kind: PluginKind, version: string): Promise<{ plugin: Plugin; version: PluginVersion }> {
    const { accounts, api } = this.d, id = accounts?.signedIn?.id
    if (!accounts || !api || !id) throw new LauncherError('MOD_UNAVAILABLE', { details: NOT_ASKED })
    const plugin = await accounts.forSelected(id, (token) => api.plugin(token, slug)), [newest] = versionsFor(plugin, { kind, version })
    if (plugin.slug !== slug || !newest) throw new LauncherError('MOD_UNAVAILABLE')
    return { plugin, version: newest }
  }

  download(file: PluginFile, destination: string, transfer?: Transfer): Promise<string> {
    return this.d.download(file, destination, transfer)
  }
}
