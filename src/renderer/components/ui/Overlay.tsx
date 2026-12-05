import { useLayoutEffect, useRef } from 'react'
import type { ComponentProps, RefObject } from 'react'
import { clsx } from 'clsx'

interface OverlayProps extends ComponentProps<'dialog'> {
  onDismiss(): void
  initialFocus?: RefObject<HTMLElement | null>
}

export function Overlay({ className, onDismiss, initialFocus, ...props }: OverlayProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pressedBackdrop = useRef(false)
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    const opener = document.activeElement
    element.showModal()
    initialFocus?.current?.focus()
    return () => {
      element.close()
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [initialFocus])

  return (
    <dialog
      {...props}
      ref={dialog}
      className={clsx('ui-overlay', className)}
      onCancel={(event) => {
        event.preventDefault()
        onDismiss()
      }}
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget) onDismiss()
        pressedBackdrop.current = false
      }}
    />
  )
}
