import type { FriendMod } from '@shared/friendMods'

/** A project on Modrinth whose file calls itself `id`. */
export interface FoundMod { id: string; project: string; title: string }

/** The mods that only a game started for a certain server gets. */
export interface JoinModsPort {
  /**
   * `add` — what the player does not have in this version; `unknown` — those of them that are neither here nor on Modrinth; `replaced` — the
   * player's own mods that step aside in that game.
   */
  compare(version: string, mods: readonly FriendMod[]): Promise<{ add: FriendMod[]; replaced: string[]; unknown: FriendMod[] }>
  /** From Modrinth only, each checked by its hash. */
  install(mods: readonly FriendMod[], onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<void>
  /** The project of the mod with this id; null — there is no certain answer. */
  find(id: string, version: string): Promise<FoundMod | null>
  installFound(found: readonly FoundMod[], version: string, onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<FriendMod[]>
}
