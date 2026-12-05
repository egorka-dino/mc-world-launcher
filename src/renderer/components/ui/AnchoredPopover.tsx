import { useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'

export function AnchoredPopover({
  id,
  label,
  anchor,
  side,
  onDismiss,
  children,
}: {
  id: string
  label: string
  anchor: RefObject<HTMLButtonElement | null>
  side: 'above' | 'left'
  onDismiss(restoreFocus: boolean): void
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
      const container = side === 'left' ? trigger.closest('.server-list')?.getBoundingClientRect() : undefined
      if (container && (rect.top < container.top || rect.bottom > container.bottom)) {
        dismiss.current(false)
        return
      }
      element.style.maxHeight = `${side === 'above' ? Math.max(100, rect.top - 2 * inset) : innerHeight - 2 * inset}px`
      const { offsetWidth: width, offsetHeight: height } = element
      const x = side === 'above' ? rect.left : rect.left - width - inset
      const y = side === 'above' ? rect.top - height - inset : rect.top
      element.style.left = `${Math.max(inset, Math.min(x, innerWidth - width - inset))}px`
      element.style.top = `${Math.max(inset, Math.min(y, innerHeight - height - inset))}px`
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    observer?.observe(element)
    place()
    element.focus()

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
  }, [anchor, side])

  return createPortal(
    <div
      id={id}
      role="dialog"
      aria-label={label}
      ref={panel}
      tabIndex={-1}
      className="anchored-popover"
      onKeyDown={(event) => {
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
