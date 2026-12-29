import type { AddonChange, AddonMismatch, ServerAddon } from '@shared/addons'
import type { ConfigFile } from '@shared/configs'
import type { AddonKind } from '@shared/mods'
import type { FriendMod } from '@shared/friendMods'

/** What the plugins and mods of a server depend on. */
export interface AddonServer {
  dir: string
  version: string
  kind: AddonKind
  /** It has the pinned plugins for mobs, and nothing may take their place. */
  mobs: boolean
}
/** A mod or a plugin as the owner of its settings. */
export interface ConfigOwner {
  /** `ServerAddon.file` on a server, the project id in the game. */
  key: string
  /** The name of the plugin or the id of the mod first. */
  ids: string[]
  name: string
  enabled: boolean
  /** The launcher looks after it: nothing to change there. */
  locked?: boolean
  /** The files its author has described. */
  files?: ConfigFile[] | undefined
}
/** Where settings are: `plugins/` of Paper, `config/` of Fabric and of the game. */
export interface ConfigPlace { dir: string; base: 'plugins' | 'config'; owners: ConfigOwner[] }

/** An update that nobody has asked for: it must not get in the way of a start. */
export interface UpdateWatch {
  /** Of everything there is to download, 0..1. */
  progress(fraction: number): void
  /** This plugin stays as it is. */
  failed(id: string, error: unknown): void
  signal?: AbortSignal | undefined
}

/** A file that got another name, or went away. */
export type AddonMove = [from: string, to: string | null]

/**
 * The plugins and mods of own servers. A change is first written down as a whole and then done with the files, only while the server does
 * not work: Windows does not let go of an open JAR, and a half of a change never stays.
 */
export interface AddonsPort {
  list(server: AddonServer): Promise<ServerAddon[]>
  owners(server: AddonServer): Promise<ConfigOwner[]>
  /** The mods a friend's game needs to get in; null — such a server asks nothing of the game. */
  forFriends(server: AddonServer): Promise<FriendMod[] | null>
  /** Those of them that came from the MC World catalog. Asks nobody. */
  fromCatalog(server: AddonServer): Promise<FriendMod[]>
  /** `idle` — whether the files may be touched at this moment. */
  change(server: AddonServer, change: AddonChange, idle: () => boolean): Promise<void>
  /**
   * A JAR the owner has chosen on this computer. One that is certainly for another Minecraft is not put anywhere, and the answer says why;
   * `agreed` — the SHA-512 of the file the owner wants all the same.
   */
  add(server: AddonServer, path: string, idle: () => boolean, agreed?: string): Promise<AddonMismatch | null>
  /**
   * Before a start: the plugins and mods from the MC World catalog get the version that is first there now. Each of them changes as a whole
   * or not at all. Never for a server that works.
   */
  update(server: AddonServer, watch: UpdateWatch): Promise<void>
  /** Before a start and after an end: does with the files what is still only written down. */
  settle(server: AddonServer): Promise<AddonMove[]>
  /** There are changes a working server does not know about. */
  pending(server: AddonServer): Promise<boolean>
  /** What did not let the server start, only when its log names it. */
  culprit(server: AddonServer, log: readonly string[]): Promise<{ file: string; title: string } | null>
}
