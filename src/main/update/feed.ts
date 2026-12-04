import semver from 'semver'
import { parse } from 'yaml'
import { z } from 'zod'
import { readLimited, safeFetch } from './net'

export type UpdatePlatform = 'mac' | 'windows'
const FEED_FILES = { mac: 'latest-mac.yml', windows: 'latest.yml' }
export const FEED_TIMEOUT_MS = 15_000

const feedSchema = z.object({
  version: z.string().min(1),
  files: z
    .array(z.object({ url: z.string().min(1), sha512: z.string().min(1), size: z.number().int().positive() }))
    .min(1),
  releaseDate: z.string().min(1),
})

/** One downloadable file of a release. `url` is absolute and on the same origin as the feed. */
export interface FeedFile {
  url: string
  sha512: string
  size: number
}

export interface Feed {
  version: string
  files: FeedFile[]
  releaseDate: string
}

export class FeedError extends Error {}

/** Parse and validate `latest-mac.yml` (electron-builder's generic feed). File URLs are resolved against the feed URL. */
export function parseFeed(text: string, feedUrl: string): Feed {
  let raw: unknown
  try {
    raw = parse(text)
  } catch {
    throw new FeedError('the update feed is not valid YAML')
  }
  const parsed = feedSchema.safeParse(raw)
  if (!parsed.success) throw new FeedError('the update feed has an unexpected shape')
  if (!semver.valid(parsed.data.version)) throw new FeedError('the update feed has an invalid version')
  const base = new URL(`${feedUrl.replace(/\/+$/, '')}/`)
  const files = parsed.data.files.map((f) => {
    let url: URL
    try {
      url = new URL(f.url, base)
    } catch {
      throw new FeedError('the update feed has an invalid file URL')
    }
    // A release feed only ever points at files next to itself.
    if (url.origin !== base.origin) throw new FeedError('the update feed points at another host')
    return { url: url.href, sha512: f.sha512, size: f.size }
  })
  return { version: parsed.data.version, files, releaseDate: parsed.data.releaseDate }
}

/** Newer than the running version, and a plain release (a prerelease is never offered). */
export function isNewer(remote: string, current: string): boolean {
  return semver.valid(remote) !== null && semver.prerelease(remote) === null && semver.valid(current) !== null && semver.gt(remote, current)
}

const MAX_FEED_BYTES = 256 * 1024

export async function fetchFeed(feedUrl: string, fetchImpl: typeof fetch = fetch, platform: UpdatePlatform = 'mac'): Promise<Feed> {
  const url = `${feedUrl.replace(/\/+$/, '')}/${FEED_FILES[platform]}`
  const res = await safeFetch(url, { signal: AbortSignal.timeout(FEED_TIMEOUT_MS) }, fetchImpl)
  if (!res.ok) throw new FeedError(`the update feed answered ${res.status}`)
  let bytes: Uint8Array
  try {
    bytes = await readLimited(res, MAX_FEED_BYTES)
  } catch {
    throw new FeedError('the update feed is too large')
  }
  return parseFeed(Buffer.from(bytes).toString('utf8'), feedUrl)
}

/** The log must not carry query strings (signed URLs): keep origin and path only. */
export function stripQuery(raw: string): string {
  try {
    const u = new URL(raw)
    return `${u.origin}${u.pathname}`
  } catch {
    return '<invalid url>'
  }
}
