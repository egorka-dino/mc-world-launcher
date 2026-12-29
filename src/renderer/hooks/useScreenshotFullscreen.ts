import { useCallback, useEffect, useRef, useState } from 'react'

export function useScreenshotFullscreen() {
  const surface = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [controls, setControls] = useState(false)

  const isActive = () => document.fullscreenElement === surface.current && surface.current !== null

  const revealControls = useCallback(() => {
    if (!surface.current || document.fullscreenElement !== surface.current) return
    clearTimeout(timer.current)
    setControls(true)
    timer.current = setTimeout(() => setControls(false), 2000)
  }, [])

  useEffect(() => {
    const element = surface.current
    let active = false
    function sync() {
      if (document.fullscreenElement === element && element !== null) {
        active = true
        element.focus()
        revealControls()
      } else if (active) {
        active = false
        clearTimeout(timer.current)
        setControls(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('fullscreenchange', sync)
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      clearTimeout(timer.current)
    }
  }, [revealControls])

  async function toggle() {
    const element = surface.current
    if (!element) return
    if (isActive()) await document.exitFullscreen()
    else await element.requestFullscreen()
  }

  return { surface, trigger, controls, isActive, toggle, revealControls }
}
