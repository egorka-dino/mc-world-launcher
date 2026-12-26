import type { AddonChange, ServerAddon } from '@shared/addons'
import type { AddonKind } from '@shared/mods'

/** What the plugins and mods of a server depend on. */
export interface AddonServer {
  dir: string
  version: string
  kind: AddonKind
  /** It has the pinned plugins for mobs, and nothing may take their place. */
  mobs: boolean
}
/** A file that got another name, or went away. */
export type AddonMove = [from: string, to: string | null]

/**
 * The plugins and mods of own servers. A change is first written down as a whole and then done with the files, only while the server does
 * not work: Windows does not let go of an open JAR, and a half of a change never stays.
 */
export interface AddonsPort {
  list(server: AddonServer): Promise<ServerAddon[]>
  /** `idle` — whether the files may be touched at this moment. */
  change(server: AddonServer, change: AddonChange, idle: () => boolean): Promise<void>
  /** A JAR the owner has chosen on this computer. */
  add(server: AddonServer, path: string, idle: () => boolean): Promise<void>
  /** Before a start and after an end: does with the files what is still only written down. */
  settle(server: AddonServer): Promise<AddonMove[]>
  /** There are changes a working server does not know about. */
  pending(server: AddonServer): Promise<boolean>
  /** What did not let the server start, only when its log names it. */
  culprit(server: AddonServer, log: readonly string[]): Promise<{ file: string; title: string } | null>
}
