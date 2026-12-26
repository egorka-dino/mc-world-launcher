import { useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'

export function AnchoredPopover({
  id,
  label,
  anchor,
  side,
  onDismiss,
  menuFocus,
  children,
}: {
  id: string
  label: string
  anchor: RefObject<HTMLButtonElement | null>
  side: 'above' | 'left' | 'below-end'
  onDismiss(restoreFocus: boolean): void
  menuFocus?: 'first' | 'last'
  children: ReactNode
}) {
  const panel = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onDismiss)
  useLayoutEffect(() => {
    dismiss.current = onDismiss
  }, [onDismiss])

  useLayoutEffect(() => {
    const element = panel.current
    const trigger = anchor.current
    if (!element || !trigger) return

    const place = () => {
      const rect = trigger.getBoundingClientRect()
      const inset = 8
      const boundary = side === 'left' ? '.server-list' : side === 'below-end' ? '.workspace-stage' : undefined
      const container = boundary ? trigger.closest(boundary)?.getBoundingClientRect() : undefined
      if (container && (rect.top < container.top || rect.bottom > container.bottom)) {
        dismiss.current(false)
        return
      }
      element.style.maxHeight = `${side === 'above' ? Math.max(100, rect.top - 2 * inset) : innerHeight - 2 * inset}px`
      const { offsetWidth: width, offsetHeight: height } = element
      const x = side === 'above' ? rect.left : side === 'left' ? rect.left - width - inset : rect.right - width
      const fitsBelow = rect.bottom + height + 2 * inset <= innerHeight
      const y = side === 'left' ? rect.top : side === 'below-end' && fitsBelow ? rect.bottom + inset : rect.top - height - inset
      element.style.left = `${Math.max(inset, Math.min(x, innerWidth - width - inset))}px`
      element.style.top = `${Math.max(inset, Math.min(y, innerHeight - height - inset))}px`
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    observer?.observe(element)
    place()
    const items = element.querySelectorAll<HTMLElement>('[role^="menuitem"]')
    const initial = menuFocus && (menuFocus === 'last' ? items[items.length - 1] : items[0])
    const target = initial || element
    target.focus()

    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
      event.preventDefault()
      dismiss.current(true)
    }
    function onPointer(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !element!.contains(event.target) &&
        !trigger!.contains(event.target)
      )
        dismiss.current(false)
    }
    function onFocus(event: FocusEvent) {
      if (
        event.target instanceof Node &&
        !element!.contains(event.target) &&
        !trigger!.contains(event.target)
      )
        dismiss.current(false)
    }
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('focusin', onFocus)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('focusin', onFocus)
    }
  }, [anchor, side, menuFocus])

  return createPortal(
    <div
      id={id}
      role={menuFocus ? 'menu' : 'dialog'}
      aria-label={label}
      ref={panel}
      tabIndex={-1}
      className={menuFocus ? 'anchored-popover anchored-menu' : 'anchored-popover'}
      onKeyDown={(event) => {
        if (menuFocus) {
          if (event.key === 'Tab') {
            onDismiss(true)
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]'))
          const index = items.findIndex((item) => item === event.target)
          const next = event.key === 'Home' ? 0
            : event.key === 'End' ? items.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
          items[next]?.focus()
          return
        }
        if (event.key !== 'Tab') return
        const options = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]',
          ),
        )
        const destination = event.shiftKey ? options.at(-1) : options[0]
        if (
          event.target === event.currentTarget ||
          event.target === (event.shiftKey ? options[0] : options.at(-1))
        ) {
          event.preventDefault()
          const target = destination ?? event.currentTarget
          target.focus()
        }
      }}
    >
      {children}
    </div>,
    document.body,
  )
}
