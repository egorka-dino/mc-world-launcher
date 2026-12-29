import { useEffect, useRef, useState } from 'react'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import { MOD_PAGE_SIZE, pluginSlug } from '@shared/mods'
import type { CatalogMod, ModPage, SourceKind } from '@shared/mods'
import { invoke } from '../bridge'

/** The search on Modrinth: the latest question wins, `more` adds the next page. */
export function useCatalogSearch(bridge: LauncherBridge['mods'], kind: SourceKind, version: string, enabled: boolean) {
  const [query, setText] = useState('')
  const [page, setPage] = useState<ModPage>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<PublicError>()
  const [revision, setRevision] = useState(0)
  const generation = useRef(0)

  useEffect(() => {
    if (!enabled) return
    let active = true
    const timer = setTimeout(() => {
      void invoke(() => bridge.search({ kind, version, query, offset: 0 })).then((result) => {
        if (!active) return
        if (result.ok) setPage(result.value)
        else setError(result.error)
      })
    }, query ? 250 : 0)
    return () => { active = false; clearTimeout(timer) }
  }, [bridge, kind, version, query, enabled, revision])

  function reset() {
    generation.current++
    setPage(undefined)
    setError(undefined)
    setLoadingMore(false)
  }

  async function more() {
    const previous = page
    if (!previous || previous.next == null || loadingMore) return
    const offset = previous.next
    const asked = generation.current
    setLoadingMore(true)
    setError(undefined)
    const result = await invoke(() => bridge.search({ kind, version, query, offset }))
    if (asked !== generation.current) return
    setLoadingMore(false)
    if (result.ok) {
      setPage((current) => current === previous ? {
        items: [...previous.items, ...result.value.items.filter((item) => !previous.items.some(({ id }) => id === item.id))],
        next: result.value.next,
      } : current)
    } else {
      setError(result.error)
    }
  }

  return {
    query, page, error, loadingMore, more, reset,
    setQuery(text: string) {
      reset()
      setText(text)
    },
    retry() {
      if (page) void more()
      else {
        setError(undefined)
        setRevision((previous) => previous + 1)
      }
    },
  }
}

/** The descriptions in Russian as they come; until then the ones of the authors. */
export function useTranslations(bridge: LauncherBridge['mods'], items: readonly Pick<CatalogMod, 'id' | 'description'>[] | undefined) {
  const [translations, setTranslations] = useState(new Map<string, { original: string; text: string }>())
  useEffect(() => {
    if (!items?.length) return
    let active = true
    const sources = items.filter(({ id, description }) => pluginSlug(id) === null && description.trim() && description.length <= 512)
    async function translate() {
      for (let offset = 0; active && offset < sources.length; offset += MOD_PAGE_SIZE) {
        const batch = sources.slice(offset, offset + MOD_PAGE_SIZE)
        const result = await invoke(() => bridge.translations({
          field: 'summary', items: batch.map(({ id, description }) => ({ id, text: description })),
        }))
        if (!active || !result.ok || !result.value.length) continue
        const originals = new Map(batch.map(({ id, description }) => [id, description]))
        setTranslations((previous) => {
          const next = new Map(previous)
          for (const { id, text } of result.value) {
            const original = originals.get(id)
            if (original !== undefined) next.set(id, { original, text })
          }
          return next
        })
      }
    }
    void translate()
    return () => { active = false }
  }, [bridge, items])
  return ({ id, description }: { id: string | null; description: string }): string => {
    const translation = id === null ? undefined : translations.get(id)
    return translation?.original === description ? translation.text : description
  }
}
