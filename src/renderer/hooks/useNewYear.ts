import { useEffect, useState } from 'react'
import type { LauncherBridge } from '@shared/ipc'
import { preview } from '../bridge'

export function isNewYear(date: Date): boolean {
  const month = date.getMonth()
  const day = date.getDate()
  return (month === 11 && day === 31) || (month === 0 && day <= 2)
}

function localNow(): Date {
  if (preview) {
    // ISO local date/time (no offset), e.g. ?date=2026-12-31T12:00:00
    const injected = new URLSearchParams(location.search).get('date')
    if (injected && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(injected)) {
      const date = new Date(injected)
      if (Number.isFinite(date.getTime())) return date
    }
  }
  return new Date()
}

export function useNewYear(onResume: LauncherBridge['on']['resume'], now = localNow): boolean {
  const [active, setActive] = useState(() => isNewYear(now()))

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const date = now()
      setActive(isNewYear(date))
      if (document.hidden) return
      const midnight = new Date(date)
      midnight.setHours(24, 0, 0, 0)
      // Re-read local time at least once a minute to account for a clock or time zone change.
      timer = setTimeout(refresh, Math.min(60_000, midnight.getTime() - date.getTime()))
    }
    refresh()
    const offResume = onResume(refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(timer)
      offResume()
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [now, onResume])

  return active
}
