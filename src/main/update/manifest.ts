import { createPublicKey, verify } from 'node:crypto'
import { posix } from 'node:path'
import { z } from 'zod'
import { UPDATE_PUBLIC_KEYS } from '@shared/updateKey'
import type { Feed, FeedFile, UpdatePlatform } from './feed'
import { readLimited, safeFetch } from './net'

export const MANIFEST_FILE = 'update-manifest.json'
export const MANIFEST_SIGNATURE_FILE = 'update-manifest.json.sig'
export const WINDOWS_MANIFEST_FILE = 'update-manifest-windows.json'
export const MANIFEST_PRODUCT = 'mc-world-launcher'
const MAX_MANIFEST_BYTES = 16 * 1024
const MAX_SIGNATURE_BYTES = 1024
const FETCH_TIMEOUT_MS = 15_000

export class ManifestError extends Error {}

/**
 * What the release workflow signs: exactly these fields, as the bytes of `update-manifest.json`. The signature is
 * ed25519 over those bytes (no canonicalisation, nothing to re-serialise).
 */
const manifestSchema = z.object({
  schema: z.literal(1),
  product: z.literal(MANIFEST_PRODUCT),
  version: z.string().min(1),
  file: z.string().min(1),
  size: z.number().int().positive(),
  sha512: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  notesSha256: z.string().regex(/^[0-9a-f]{64}$/).optional().catch(undefined),
})
export type Manifest = z.infer<typeof manifestSchema>

/** Verify the signature first (against any accepted key), then parse. Throws `ManifestError` for a bad signature, a bad key or bad content. */
export function verifyManifest(bytes: Uint8Array, signatureBase64: string, publicKeys: string | readonly string[] = UPDATE_PUBLIC_KEYS): Manifest {
  const sig = Buffer.from(signatureBase64.trim(), 'base64')
  const verifies = (publicKeyBase64: string): boolean => {
    try {
      const key = createPublicKey({ key: Buffer.from(publicKeyBase64, 'base64'), format: 'der', type: 'spki' })
      return sig.length === 64 && verify(null, bytes, key, sig)
    } catch {
      return false
    }
  }
  const ok = (typeof publicKeys === 'string' ? [publicKeys] : publicKeys).some(verifies)
  if (!ok) throw new ManifestError('the update manifest signature is invalid')
  let raw: unknown
  try {
    raw = JSON.parse(Buffer.from(bytes).toString('utf8'))
  } catch {
    throw new ManifestError('the update manifest is not valid JSON')
  }
  const parsed = manifestSchema.safeParse(raw)
  if (!parsed.success) throw new ManifestError('the update manifest has an unexpected shape')
  return parsed.data
}

/** The signed manifest must describe exactly the release the feed announces and the file the feed points at. */
export function checkAgainstFeed(manifest: Manifest, feed: Feed, file: FeedFile): void {
  if (manifest.version !== feed.version) throw new ManifestError('the manifest is for another version than the feed')
  if (posix.basename(new URL(file.url).pathname) !== manifest.file) throw new ManifestError('the manifest names another file than the feed')
  if (manifest.size !== file.size || manifest.sha512 !== file.sha512) throw new ManifestError('the manifest and the feed disagree about the file')
}

/**
 * Download `update-manifest.json` and its signature next to the feed and verify them. Missing or invalid → throws:
 * an update is never downloaded or extracted without a valid signature.
 */
export async function fetchSignedManifest(
  feedUrl: string,
  feed: Feed,
  file: FeedFile,
  opts: { fetch?: typeof fetch; publicKey?: string; platform?: UpdatePlatform } = {},
): Promise<Manifest> {
  const base = feedUrl.replace(/\/+$/, '')
  const name = opts.platform === 'windows' ? WINDOWS_MANIFEST_FILE : MANIFEST_FILE
  const get = async (name: string, max: number): Promise<Uint8Array> => {
    const res = await safeFetch(`${base}/${name}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }, opts.fetch)
    if (!res.ok) throw new ManifestError(`${name} answered ${res.status}`)
    return readLimited(res, max)
  }
  const [bytes, sig] = await Promise.all([get(name, MAX_MANIFEST_BYTES), get(`${name}.sig`, MAX_SIGNATURE_BYTES)])
  const manifest = verifyManifest(bytes, Buffer.from(sig).toString('utf8'), opts.publicKey)
  if (opts.platform === 'windows' && !manifest.sha256) throw new ManifestError('the Windows manifest has no SHA-256')
  checkAgainstFeed(manifest, feed, file)
  return manifest
}
