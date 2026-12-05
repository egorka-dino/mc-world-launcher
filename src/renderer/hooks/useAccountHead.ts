import { useEffect, useState } from 'react'
import type { WorldAccount } from '@shared/session'
import { headUrl } from '@shared/skins'

async function fetchHead(url: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(url, {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  })
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/png') return null
  const blob = await response.blob()
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(blob)
  })
}

/**
 * Share one fresh preview between the active account's picker and wardrobe images. `revision` changes when the launcher
 * itself changed the skin (the wardrobe), which refetches at once.
 */
export function useAccountHead(account: WorldAccount | undefined, revision = 0): string | null {
  const accountId = account?.id
  const url = headUrl(account?.nickname)
  const [head, setHead] = useState<{ accountId: string; url: string; src: string | null }>()

  useEffect(() => {
    if (!accountId || !url) return
    let request: AbortController | undefined
    const refresh = () => {
      request?.abort()
      const { signal } = (request = new AbortController())
      void fetchHead(url, signal)
        .catch(() => null)
        .then((src) => {
          if (!signal.aborted) setHead({ accountId, url, src })
        })
    }

    // Each sign-in gets a new local account ID. Returning from the site can change the skin too.
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      request?.abort()
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [accountId, url, revision])

  return head?.accountId === accountId && head?.url === url ? head.src : null
}
