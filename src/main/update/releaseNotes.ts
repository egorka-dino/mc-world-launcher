import { createHash } from 'node:crypto'
import semver from 'semver'
import { z } from 'zod'
import type { KeyValueStore } from '@core/ports'
import type { ReleaseNote, WhatsNew } from '@shared/update'
import { releaseNoteSchema } from '@shared/update'
import { readLimited, safeFetch } from './net'

export async function fetchReleaseNotes(feedUrl: string, sha256: string, fetchImpl?: typeof fetch): Promise<ReleaseNote[]> {
  const url = `${feedUrl.replace(/\/+$/, '')}/release-history.json`
  const res = await safeFetch(url, { signal: AbortSignal.timeout(5_000) }, fetchImpl)
  if (!res.ok) throw new Error(`release history answered ${res.status}`)
  const bytes = await readLimited(res, 256 * 1024)
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('release history does not match the manifest')
  return z.array(releaseNoteSchema).parse(JSON.parse(Buffer.from(bytes).toString('utf8')))
}

export function notesBetween(entries: readonly ReleaseNote[], from: string, to: string): ReleaseNote[] {
  if (!semver.valid(from) || !semver.valid(to)) return []
  return entries
    .filter(({ version }) => semver.valid(version) && semver.gt(version, from) && semver.lte(version, to))
    .sort((a, b) => semver.rcompare(a.version, b.version))
}

const KEY = 'launcherReleaseNotes'
const startupSchema = z.object({
  version: z.string().refine((value) => semver.valid(value) !== null),
  from: z.string().optional(),
})

export class ReleaseNotesHistory {
  constructor(
    private readonly store: KeyValueStore,
    private readonly version: string,
    private readonly entries: readonly ReleaseNote[],
  ) {}

  /** `justInstalled`: an installer confirmed this version but could not say which one it replaced; show this version's own notes. */
  recordStart(previousVersion?: string, justInstalled = false): void {
    const saved = startupSchema.safeParse(this.store.get(KEY))
    if (saved.success && !semver.gt(this.version, saved.data.version)) return
    const from = previousVersion ?? (saved.success ? saved.data.version : justInstalled ? this.predecessor() : undefined)
    const hasNotes = from && notesBetween(this.entries, from, this.version).length > 0
    this.store.set(KEY, { version: this.version, ...(hasNotes ? { from } : {}) })
  }

  private predecessor(): string {
    const older = this.entries.map((e) => e.version).filter((v) => semver.valid(v) && semver.lt(v, this.version)).sort(semver.rcompare)
    return older[0] ?? '0.0.0'
  }

  unread(): WhatsNew | null {
    const saved = startupSchema.safeParse(this.store.get(KEY))
    if (!saved.success || saved.data.version !== this.version || !saved.data.from) return null
    const notes = notesBetween(this.entries, saved.data.from, this.version)
    return notes.length ? { version: this.version, notes } : null
  }

  dismiss(): void {
    if (this.unread()) this.store.set(KEY, { version: this.version })
  }
}
