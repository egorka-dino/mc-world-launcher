import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicError } from '@shared/errors'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type {
  WardrobeCape,
  WardrobeKind,
  WardrobeSelectOutcome,
  WardrobeSkin,
  WardrobeTexture,
} from '@shared/wardrobe'
import { invoke } from '../bridge'

export interface Collection<T> {
  status: 'loading' | 'ready' | 'error'
  error?: PublicError | undefined
  hasProfile: boolean
  activeId: string | null
  items: T[]
  nextCursor: string | null
  loadingMore: boolean
  moreError?: PublicError | undefined
}

export interface WardrobeCollections {
  skins: Collection<WardrobeSkin>
  capes: Collection<WardrobeCape>
}

export type TextureEntry = WardrobeTexture | 'loading' | 'error'
export type ApplyResult = { ok: true; outcome: WardrobeSelectOutcome } | { ok: false; error: PublicError }

const empty = <T>(): Collection<T> => ({
  status: 'loading',
  hasProfile: true,
  activeId: null,
  items: [],
  nextCursor: null,
  loadingMore: false,
})
const initial = (): WardrobeCollections => ({ skins: empty(), capes: empty() })
/** Pages read in the background to find the active item's metadata (model, revision) when it is not on the first page. */
const ACTIVE_SEARCH_PAGES = 10
const TEXTURE_CONCURRENCY = 4

const textureKey = (kind: WardrobeKind, id: string, revision: number) => `${kind}:${id}:${revision}`

function merge<T extends { id: string }>(items: T[], more: T[]): T[] {
  const known = new Set(items.map((item) => item.id))
  return [...items, ...more.filter((item) => !known.has(item.id))]
}

/**
 * The selected account's wardrobe in the renderer. Mount it once per account (the screen is keyed by the account ID), so a
 * switch starts from empty collections and textures. A reply for another account, or one that arrives after unmount, is
 * dropped.
 */
export function useWardrobe(bridge: LauncherBridge, accountId: string | undefined) {
  const [collections, setCollections] = useState<WardrobeCollections>(initial)
  const [textures, setTextures] = useState<Record<string, TextureEntry>>({})
  const owner = useRef<{ accountId: string | undefined; generation: number }>({ accountId, generation: 0 })
  const queue = useRef<{ kind: WardrobeKind; id: string; revision: number }[]>([])
  const running = useRef(0)
  const requested = useRef(new Set<string>())

  const current = useCallback(
    (id: string | undefined, generation: number) =>
      owner.current.accountId === id && owner.current.generation === generation,
    [],
  )

  const update = useCallback(
    <K extends WardrobeKind>(kind: K, change: (value: WardrobeCollections[K]) => WardrobeCollections[K]) => {
      setCollections((value) => ({ ...value, [kind]: change(value[kind]) }))
    },
    [],
  )

  const loadPage = useCallback(
    async <K extends WardrobeKind>(kind: K, cursor: string | null, generation: number) => {
      if (!accountId) return undefined
      const result = await invoke(() => bridge.wardrobe.list(accountId, kind, cursor))
      if (!current(accountId, generation)) return undefined
      if (result.ok && result.value.accountId !== accountId) return undefined
      return result
    },
    [accountId, bridge, current],
  )

  /** First page (and more until the active item is known). Sets state only after the first reply. */
  const fetchCollection = useCallback(
    async (kind: WardrobeKind, generation: number) => {
      let result = await loadPage(kind, null, generation)
      if (!result) return
      if (!result.ok) {
        const error = result.error
        if (error.code !== 'CANCELLED') update(kind, (value) => ({ ...value, status: 'error', error }))
        return
      }
      let page = result.value
      let items = page.items as WardrobeCollections[typeof kind]['items']
      // Keep reading until the active item is known, so the preview can use its model.
      for (
        let i = 1;
        page.activeId &&
        page.nextCursor &&
        !items.some((item) => item.id === page.activeId) &&
        i < ACTIVE_SEARCH_PAGES;
        i++
      ) {
        result = await loadPage(kind, page.nextCursor, generation)
        if (!result?.ok) break
        page = { ...result.value, activeId: result.value.activeId }
        items = merge(items as never[], result.value.items as never[])
      }
      if (!current(accountId, generation)) return
      update(
        kind,
        () =>
          ({
            status: 'ready',
            hasProfile: page.hasProfile,
            activeId: page.activeId,
            items,
            nextCursor: page.nextCursor,
            loadingMore: false,
          }) as never,
      )
    },
    [accountId, current, loadPage, update],
  )

  const load = useCallback(
    (kind: WardrobeKind) => {
      update(kind, (value) => ({ ...value, status: 'loading', error: undefined }))
      return fetchCollection(kind, owner.current.generation)
    },
    [fetchCollection, update],
  )

  const loadMore = useCallback(
    async (kind: WardrobeKind) => {
      const generation = owner.current.generation
      const cursor = collections[kind].nextCursor
      if (!cursor || collections[kind].loadingMore) return
      update(kind, (value) => ({ ...value, loadingMore: true, moreError: undefined }))
      const result = await loadPage(kind, cursor, generation)
      if (!result) return
      if (!result.ok) {
        const error = result.error
        update(kind, (value) => ({
          ...value,
          loadingMore: false,
          moreError: error.code === 'CANCELLED' ? undefined : error,
        }))
        return
      }
      const page = result.value
      update(kind, (value) => ({
        ...value,
        loadingMore: false,
        hasProfile: page.hasProfile,
        activeId: page.activeId,
        items: merge(value.items as never[], page.items as never[]),
        nextCursor: page.nextCursor,
      }))
    },
    [collections, loadPage, update],
  )

  const pumpRef = useRef<() => void>(() => undefined)
  const pump = useCallback(() => pumpRef.current(), [])
  useEffect(() => {
    pumpRef.current = () => {
      if (!accountId) return
      while (running.current < TEXTURE_CONCURRENCY && queue.current.length > 0) {
        const next = queue.current.shift()!
        const generation = owner.current.generation
        const key = textureKey(next.kind, next.id, next.revision)
        running.current++
        void invoke(() => bridge.wardrobe.texture(accountId, next.kind, next.id, next.revision)).then(
          (result: IpcResult<WardrobeTexture>) => {
            if (!current(accountId, generation)) return
            running.current--
            if (result.ok && result.value.accountId !== accountId) return
            // A cancelled request belongs to an account that is no longer selected; this hook resets on the switch anyway.
            if (!result.ok && result.error.code === 'CANCELLED') requested.current.delete(key)
            else setTextures((value) => ({ ...value, [key]: result.ok ? result.value : 'error' }))
            pumpRef.current()
          },
        )
      }
    }
  }, [accountId, bridge, current])

  /** The texture of an item, asked for on first use. */
  const texture = useCallback(
    (kind: WardrobeKind, item: { id: string; revision: number } | undefined): TextureEntry | undefined => {
      if (!item || !accountId) return undefined
      const key = textureKey(kind, item.id, item.revision)
      const known = textures[key]
      if (known) return known
      if (!requested.current.has(key)) {
        requested.current.add(key)
        queue.current.push({ kind, id: item.id, revision: item.revision })
        queueMicrotask(pump)
      }
      return 'loading'
    },
    [accountId, pump, textures],
  )

  const retryTexture = useCallback((kind: WardrobeKind, item: { id: string; revision: number }) => {
    const key = textureKey(kind, item.id, item.revision)
    requested.current.delete(key)
    setTextures((value) => {
      const next = { ...value }
      delete next[key]
      return next
    })
  }, [])

  const apply = useCallback(
    async (kind: WardrobeKind, id: string | null): Promise<ApplyResult | undefined> => {
      if (!accountId) return undefined
      const generation = owner.current.generation
      const previousId = collections[kind].activeId
      const result = await invoke(() => bridge.wardrobe.select(accountId, kind, id, previousId))
      if (!current(accountId, generation)) return undefined
      if (!result.ok)
        return result.error.code === 'CANCELLED' ? undefined : { ok: false, error: result.error }
      if (result.value.accountId !== accountId) return undefined
      const { outcome, state } = result.value
      if (state)
        update(kind, (value) => ({ ...value, hasProfile: state.hasProfile, activeId: state.activeId }))
      if (outcome === 'missing') void load(kind)
      return { ok: true, outcome }
    },
    [accountId, bridge, collections, current, load, update],
  )

  const reload = useCallback(() => {
    void load('skins')
    void load('capes')
  }, [load])

  useEffect(() => {
    const generation = owner.current.generation + 1
    owner.current = { accountId, generation }
    if (accountId) {
      void fetchCollection('skins', generation)
      void fetchCollection('capes', generation)
    }
    return () => {
      // Late replies for this mount are ignored from now on.
      if (owner.current.generation === generation)
        owner.current = { accountId: undefined, generation: generation + 1 }
      queue.current = []
      running.current = 0
      requested.current = new Set()
    }
    // One load per mount; the screen remounts for another account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId])

  return { collections, texture, retryTexture, load, loadMore, apply, reload }
}
