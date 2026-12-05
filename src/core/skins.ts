import { SKINS_CSL_ROOT } from '@shared/skins'
import type { SkinPins } from '@shared/skins'

/** Every jar the launcher puts into `mods/` starts with this, so a player's own file is never taken for ours. */
export const OWN_MOD_PREFIX = 'mc-world-'
/** CustomSkinLoader's folder and config inside the game folder (`MinecraftUtil.getMinecraftDataDir()/CustomSkinLoader`). */
export const CSL_DIR = 'CustomSkinLoader'
export const CSL_CONFIG = 'CustomSkinLoader.json'

/** Profiles CustomSkinLoader asks, in order: MC-World first, then Mojang for names MC-World has no skin for. */
export const CSL_LOADLIST = [
  { name: 'MCWorld', type: 'CustomSkinAPI', root: SKINS_CSL_ROOT },
  // CustomSkinLoader fills in Mojang's API and session roots for the profile named "Mojang".
  { name: 'Mojang', type: 'MojangAPI' },
] as const

export function ownModFileName(pins: SkinPins): string {
  return `${OWN_MOD_PREFIX}${pins.customSkinLoader.fileName}`
}

/**
 * The Fabric version JSON for `gameVersion`, written to `versions/<id>/<id>.json`. Every library carries its pinned path,
 * URL, size and SHA-1 (the form XMCL resolves), so nothing about it is taken from the network at run time.
 */
export function fabricVersionJson(gameVersion: string, pins: SkinPins): { id: string; json: string } | null {
  if (!Object.hasOwn(pins.profiles, gameVersion)) return null
  const p = pins.profiles[gameVersion]!
  const libraries = p.libraries.map((name) => {
    const lib = pins.libraries[name]
    if (!lib) throw new Error(`pinned library missing: ${name}`)
    return { name, downloads: { artifact: { path: lib.path, url: lib.url, sha1: lib.sha1, size: lib.size } } }
  })
  const json = {
    id: p.id,
    inheritsFrom: gameVersion,
    type: 'release',
    // Fixed times: the file only changes when the pins change.
    releaseTime: '2026-01-01T00:00:00+00:00',
    time: '2026-01-01T00:00:00+00:00',
    mainClass: p.mainClass,
    arguments: { game: p.game, jvm: p.jvm },
    libraries,
  }
  return { id: p.id, json: `${JSON.stringify(json, null, 2)}\n` }
}

/**
 * CustomSkinLoader's config with our load list. The player's other settings are kept; the load list is always ours
 * (the mod rewrites the file on every start, so it is set again before every launch). An unreadable file starts fresh.
 */
export function cslConfig(existing: string | null, pins: SkinPins): string {
  let base: Record<string, unknown> = {}
  if (existing !== null) {
    try {
      const parsed: unknown = JSON.parse(existing)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed as Record<string, unknown>
    } catch {
      // broken file: replaced
    }
  }
  const config = {
    ...base,
    version: typeof base['version'] === 'string' ? base['version'] : pins.customSkinLoader.version,
    buildNumber: typeof base['buildNumber'] === 'number' ? base['buildNumber'] : 0,
    loadlist: CSL_LOADLIST,
  }
  return `${JSON.stringify(config, null, 2)}\n`
}

export interface ModPlan {
  /** Put our jar into mods/. False when the player has their own CustomSkinLoader (two copies stop the game). */
  install: boolean
  /** Our old jars to delete (only names we wrote earlier, never the player's files). */
  remove: string[]
  /** What we manage after this run. */
  managed: string[]
  /** The player's own CustomSkinLoader jar, when there is one. */
  playerCopy: string | null
}

/** Which of our files to add and remove in `mods/`, given what is there and what we wrote last time. */
export function planMods(present: readonly string[], previouslyManaged: readonly string[], want: string): ModPlan {
  const ours = (name: string): boolean => name.startsWith(OWN_MOD_PREFIX) && previouslyManaged.includes(name)
  const playerCopy = present.find((n) => /customskinloader/i.test(n) && /\.jar$/i.test(n) && n !== want && !ours(n)) ?? null
  const keep = playerCopy === null ? [want] : []
  return {
    install: playerCopy === null,
    remove: present.filter((n) => ours(n) && !keep.includes(n)),
    managed: keep,
    playerCopy,
  }
}
