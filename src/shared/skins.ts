import { SKIN_PINS } from './skinPins.generated'

/** MC-World skins (ARCHITECTURE §16). The site serves CustomSkinLoader's "CustomSkinAPI" and player heads. */
export const SKINS_SITE = 'https://mc-world.egorka.fun'
/** CustomSkinAPI root: `<root><nick>.json`, textures at `<root>textures/<hash>`. Must end with `/`. */
export const SKINS_CSL_ROOT = `${SKINS_SITE}/api/skins/csl/`

export interface PinnedFile {
  url: string
  size: number
  sha1: string
  sha256: string
}

export interface PinnedLibrary extends PinnedFile {
  /** Maven coordinates. */
  name: string
  /** Path under `libraries/`. */
  path: string
}

export interface PinnedFabricProfile {
  /** Version id of the Fabric profile, e.g. `fabric-loader-0.20.1-26.3`. */
  id: string
  mainClass: string
  jvm: string[]
  game: string[]
  /** Keys of `SkinPins.libraries`, in class path order. */
  libraries: string[]
  /** Local compatibility build when the default release cannot run on this Minecraft version. */
  customSkinLoader?: PinnedSkinMod
}

export interface PinnedSkinMod extends Omit<PinnedFile, 'url'> {
  version: string
  fileName: string
  /** Omitted for a jar bundled with the launcher. */
  url?: string
}

export interface SkinPins {
  fabricLoader: string
  customSkinLoader: PinnedSkinMod & { url: string }
  libraries: Record<string, PinnedLibrary>
  /** Minecraft version → its Fabric profile. A version without an entry runs vanilla, without skins. */
  profiles: Record<string, PinnedFabricProfile>
}

export { SKIN_PINS }

/** Whether skins work in this Minecraft version (Fabric and the skin mod are pinned for it). */
export function skinsSupported(versionId: string, pins: SkinPins = SKIN_PINS): boolean {
  return Object.hasOwn(pins.profiles, versionId)
}

/** Nicknames that may go into a URL path (the launcher's own nickname rule plus Mojang's legacy names). */
const HEAD_NICK = /^[A-Za-z0-9_]{1,16}$/

/** The site's head picture for a nickname, or null when the name cannot be asked for (the default head is shown). */
export function headUrl(nickname: string | null | undefined, size = 64): string | null {
  if (!nickname || !HEAD_NICK.test(nickname)) return null
  return `${SKINS_SITE}/api/skins/head/${encodeURIComponent(nickname)}.png?size=${size}`
}
