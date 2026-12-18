import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { CatalogTranslations, McWorldCatalogTranslator } from '@adapters/minecraft/catalogTranslations'
import type { KeyValueStore } from '@core/ports'

describe('catalog translation cache', () => {
  it('only accepts translations for the exact source and reuses them after restart', async () => {
    const saved = new Map<string, unknown>()
    const store: KeyValueStore = {
      get: <T>(key: string) => saved.get(key) as T | undefined,
      set: (key, value) => saved.set(key, value),
    }
    const text = 'Faster rendering'
    const sourceHash = createHash('sha256').update(text).digest('hex')
    const translation = { id: 'Sodium', text: 'Ускоряет отрисовку' }
    const request = vi.fn(async (value: string | URL | Request) => {
      const url = new URL(String(value))
      expect(url.pathname).toBe('/api/launcher/catalog-translations')
      expect(Object.fromEntries(url.searchParams)).toEqual({ field: 'summary', ids: 'Sodium' })
      return Response.json({ translations: [{ ...translation, sourceHash }] })
    })
    const provider = new McWorldCatalogTranslator('https://example.test', request)
    const get = (source: string) => new CatalogTranslations(store, provider).get({
      field: 'summary', items: [{ id: 'Sodium', text: source }],
    })
    expect(await get(text)).toEqual([translation])
    expect(await get(text)).toEqual([translation])
    expect(request).toHaveBeenCalledTimes(1)
    expect(await get('Changed source description')).toEqual([])
    expect(request).toHaveBeenCalledTimes(2)
  })
})
