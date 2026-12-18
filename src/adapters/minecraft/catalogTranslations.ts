import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { KeyValueStore } from '@core/ports'
import { modIdSchema, MOD_PAGE_SIZE } from '@shared/mods'
import type { CatalogTranslation, CatalogTranslationRequest } from '@shared/mods'
import { SKINS_SITE } from '@shared/skins'
import { readLimited } from '../http/readLimited'

type Field = CatalogTranslationRequest['field']
const CAPACITY = { summary: 500, body: 24 }
const MAX_OUTPUT = { summary: 820, body: 25_600 }
const sourceHashSchema = z.string().regex(/^[a-f0-9]{64}$/)
const translationSchema = z.object({
  id: modIdSchema,
  sourceHash: sourceHashSchema,
  text: z.string().trim().min(1).max(MAX_OUTPUT.body),
})
type RemoteTranslation = z.infer<typeof translationSchema>
const replySchema = z.object({ translations: z.array(translationSchema).max(MOD_PAGE_SIZE) })

export interface CatalogTranslator {
  translate(field: Field, ids: string[]): Promise<RemoteTranslation[]>
}

export class McWorldCatalogTranslator implements CatalogTranslator {
  constructor(private readonly origin = SKINS_SITE, private readonly request: typeof fetch = fetch) {}

  async translate(field: Field, ids: string[]): Promise<RemoteTranslation[]> {
    const url = new URL('/api/launcher/catalog-translations', this.origin)
    url.search = new URLSearchParams({ field, ids: ids.join(',') }).toString()
    const response = await this.request(url, { signal: AbortSignal.timeout(32_000), redirect: 'error' })
    if (!response.ok) {
      await response.body?.cancel()
      return []
    }
    return replySchema.parse(JSON.parse(Buffer.from(await readLimited(response, 128 * 1024)).toString('utf8'))).translations
  }
}

export class CatalogTranslations {
  private readonly pending = new Map<string, Promise<RemoteTranslation[]>>()

  constructor(private readonly store: KeyValueStore, private readonly translator: CatalogTranslator) {}

  async get({ field, items }: CatalogTranslationRequest): Promise<CatalogTranslation[]> {
    const storageKey = `catalogTranslationsRuV1.${field}`
    const entry = z.tuple([
      z.string().regex(/^[A-Za-z0-9]{1,32}:[a-f0-9]{64}$/),
      z.string().min(1).max(MAX_OUTPUT[field]),
    ])
    const readCache = () => {
      const saved = z.array(entry).max(CAPACITY[field]).safeParse(this.store.get(storageKey))
      return new Map(saved.success ? saved.data : [])
    }
    const cache = readCache()
    const sources = items.filter(({ text }) => text.trim()).map(({ id, text }) => ({
      id, key: `${id}:${createHash('sha256').update(text).digest('hex')}`,
    }))
    const missing = new Set(sources.filter(({ key }) => !cache.has(key)).map(({ key }) => key))
    if (missing.size) {
      const ids = [...new Set(sources.filter(({ key }) => missing.has(key)).map(({ id }) => id))].sort()
      const remote = await this.fetch(field, ids)
      const updated = readCache()
      let changed = false
      for (const { id, sourceHash, text } of remote) {
        const key = `${id}:${sourceHash}`
        if (missing.has(key) && text.length <= MAX_OUTPUT[field]) {
          cache.set(key, text)
          updated.set(key, text)
          changed = true
        }
      }
      if (changed) {
        try { this.store.set(storageKey, [...updated].slice(-CAPACITY[field])) } catch { /* The reply still works. */ }
      }
    }
    return sources.flatMap(({ id, key }) => {
      const text = cache.get(key)
      return text ? [{ id, text }] : []
    })
  }

  private fetch(field: Field, ids: string[]): Promise<RemoteTranslation[]> {
    const key = `${field}:${ids.join(',')}`
    const pending = this.pending.get(key)
    if (pending) return pending
    const job = this.translator.translate(field, ids).catch(() => []).finally(() => this.pending.delete(key))
    this.pending.set(key, job)
    return job
  }
}
