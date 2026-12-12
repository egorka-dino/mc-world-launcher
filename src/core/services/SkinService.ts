import { join } from 'node:path'
import { SKIN_PINS } from '@shared/skins'
import type { PinnedSkinMod, SkinPins } from '@shared/skins'
import type { KeyValueStore, Logger, PinnedDownload, PinnedResource, SkinFiles } from '../ports'
import { CSL_CONFIG, CSL_DIR, cslConfig, fabricVersionJson, ownModFileName, planMods } from '../skins'

/** Per game folder: the jars this launcher put into `mods/` (only these are ever removed). */
const MANAGED_KEY = 'managedMods'
/** Fabric and the skin mod are a few MB; a slow mirror must not hold the Play button for long. */
const PREPARE_TIMEOUT_MS = 90_000

export type SkinOutcome = 'on' | 'unsupported' | 'failed'

export interface SkinPreparation {
  /** The version to start: the Fabric profile when skins are on, otherwise the vanilla version. */
  versionId: string
  skins: SkinOutcome
}

export interface SkinServiceDeps {
  files: SkinFiles
  store: KeyValueStore
  logger: Logger
  pins?: SkinPins
  timeoutMs?: number
}

/**
 * MC-World skins in game (ARCHITECTURE §16): before every launch, Fabric and CustomSkinLoader are put into the game folder
 * for the selected version, with the mod's config pointing at the site. Best effort: anything that goes wrong is logged
 * and the game starts vanilla, without skins; the vanilla version itself is never changed.
 */
export class SkinService {
  private readonly pins: SkinPins

  constructor(private readonly d: SkinServiceDeps) {
    this.pins = d.pins ?? SKIN_PINS
  }

  async prepare(versionId: string, gameDir: string, signal?: AbortSignal): Promise<SkinPreparation> {
    const fabric = fabricVersionJson(versionId, this.pins)
    if (!fabric) {
      this.d.logger.info('skins: no Fabric for this version, starting vanilla', { versionId })
      return { versionId, skins: 'unsupported' }
    }
    const timeout = AbortSignal.timeout(this.d.timeoutMs ?? PREPARE_TIMEOUT_MS)
    const sig = signal ? AbortSignal.any([signal, timeout]) : timeout
    const mod = this.pins.profiles[versionId]!.customSkinLoader ?? this.pins.customSkinLoader
    try {
      await this.install(versionId, fabric, mod, gameDir, sig)
      this.d.logger.info('skins: ready', { versionId: fabric.id, mod: mod.version })
      return { versionId: fabric.id, skins: 'on' }
    } catch (e) {
      this.d.logger.warn('skins: setup failed, starting vanilla', { versionId, error: e instanceof Error ? e.message : String(e) })
      return { versionId, skins: 'failed' }
    }
  }

  private async install(gameVersion: string, fabric: { id: string; json: string }, mod: PinnedSkinMod, gameDir: string, signal: AbortSignal): Promise<void> {
    const { files } = this.d
    const modsDir = join(gameDir, 'mods')
    const want = ownModFileName(mod)
    const managedAll = this.managedMap()
    const plan = planMods(await files.list(modsDir), managedAll[gameDir] ?? [], want)
    if (plan.playerCopy) this.d.logger.info('skins: the player has their own CustomSkinLoader; ours is not added', { file: plan.playerCopy })

    const downloads: (PinnedDownload | PinnedResource)[] = this.pins.profiles[gameVersion]!.libraries.map((name) => {
      const lib = this.pins.libraries[name]!
      return { path: join(gameDir, 'libraries', ...lib.path.split('/')), url: lib.url, size: lib.size, sha256: lib.sha256 }
    })
    if (plan.install) {
      downloads.push({
        path: join(modsDir, want),
        size: mod.size,
        sha256: mod.sha256,
        ...(mod.url ? { url: mod.url } : { resource: mod.fileName }),
      })
    }
    await files.ensure(downloads, signal)

    // Only after every file is valid: a version JSON whose libraries are missing would start a broken game.
    await files.write(join(gameDir, 'versions', fabric.id, `${fabric.id}.json`), fabric.json)
    const configPath = join(gameDir, CSL_DIR, CSL_CONFIG)
    await files.write(configPath, cslConfig(await files.read(configPath), mod))
    for (const name of plan.remove) await files.remove(join(modsDir, name))
    this.d.store.set(MANAGED_KEY, { ...managedAll, [gameDir]: plan.managed })
  }

  private managedMap(): Record<string, string[]> {
    const raw = this.d.store.get<unknown>(MANAGED_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Record<string, string[]> = {}
    for (const [dir, list] of Object.entries(raw as Record<string, unknown>)) {
      if (Array.isArray(list)) out[dir] = list.filter((x): x is string => typeof x === 'string')
    }
    return out
  }
}
