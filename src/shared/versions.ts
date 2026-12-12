import { z } from 'zod'
import type { InstallStatus } from './lifecycle'

/** Versions validated on real hardware. Only these are advertised as supported (spec FR-02). */
export const SUPPORTED_VERSIONS: readonly string[] = ['26.4', '26.3', '1.21.1']
/** Default for new installs (MC World commands need 1.21.5+). A saved choice is never changed when this moves. */
export const DEFAULT_VERSION = '26.3'

/**
 * Java major version of each verified version, for display only (Settings → Java). The real requirement still
 * comes from the version JSON (JavaService); an unknown version has no entry and shows no detected Java.
 */
export const VERIFIED_JAVA_MAJOR: Readonly<Record<string, number>> = { '26.4': 25, '26.3': 25, '1.21.1': 21 }

export const MINECRAFT_VERSION_ID = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/
export const versionIdSchema = z.string().regex(MINECRAFT_VERSION_ID)

/** One entry of Mojang's version_manifest_v2.json (extra keys are tolerated and dropped). */
export const rawVersionEntrySchema = z.object({
  id: z.string(),
  type: z.string(),
  url: z.url(),
  time: z.string(),
  releaseTime: z.string(),
  sha1: z.string().regex(/^[0-9a-f]{40}$/),
  complianceLevel: z.number().optional(),
})

export const rawVersionManifestSchema = z.object({
  latest: z.object({ release: z.string(), snapshot: z.string() }),
  versions: z.array(rawVersionEntrySchema),
})

export type RawVersionEntry = z.infer<typeof rawVersionEntrySchema>
export type RawVersionManifest = z.infer<typeof rawVersionManifestSchema>

/** What the installer needs to fetch a version: the manifest entry (url + sha1 of the version JSON). */
export interface MinecraftVersionMeta {
  id: string
  url: string
  sha1: string
  releaseTime: string
}

export interface VersionItem {
  id: string
  releaseTime: string
  /** In SUPPORTED_VERSIONS. Unsupported items are shown only with "Показывать непроверенные версии". */
  supported: boolean
  /** VersionService returns `unknown`; GameController fills in the real status for the selected version. */
  install: InstallStatus
}

export interface VersionList {
  items: VersionItem[]
  source: 'network' | 'cache'
  /** Epoch ms when the manifest was fetched from the network. */
  fetchedAt: number
}
