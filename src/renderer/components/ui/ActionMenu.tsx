import { createContext, useContext, useId, useRef, useState } from 'react'
import type { ComponentProps, KeyboardEvent, ReactNode } from 'react'
import { clsx } from 'clsx'
import { Ellipsis } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { AnchoredPopover } from './AnchoredPopover'
import { Button, IconButton } from './Button'

const CloseMenu = createContext<() => void>(() => undefined)

/** Closes the menu, returns the focus to its button and runs `onPick`. A disabled item stays reachable with the keyboard. */
export function MenuItem({ onPick, disabled = false, danger = false, ...props }: Omit<ComponentProps<'button'>, 'onClick' | 'disabled'> & {
  onPick(): void
  disabled?: boolean
  danger?: boolean
}) {
  const close = useContext(CloseMenu)
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      aria-disabled={disabled}
      className={clsx('hosted-menu-item', danger && 'text-danger-text')}
      onClick={() => {
        if (disabled) return
        close()
        onPick()
      }}
      {...props}
    />
  )
}

/** A button («⋯» unless given another icon) and its menu of `MenuItem`s. */
export function ActionMenu({ label, menuLabel = label, icon: Icon = Ellipsis, compact = false, children }: {
  label: string
  /** The name of the menu, when the button's own does not say what it is about. */
  menuLabel?: string
  icon?: LucideIcon
  /** In the servers panel: the size of its other buttons, and no tooltip that the edge of the list would cut. */
  compact?: boolean
  children: ReactNode
}) {
  const anchor = useRef<HTMLButtonElement>(null)
  const id = useId()
  const [focus, setFocus] = useState<'first' | 'last' | null>(null)
  function dismiss(restoreFocus: boolean) {
    if (restoreFocus) anchor.current?.focus()
    setFocus(null)
  }
  const props = {
    ref: anchor,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': focus !== null,
    'aria-controls': focus ? id : undefined,
    onClick: () => (focus ? dismiss(true) : setFocus('first')),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      setFocus(event.key === 'ArrowUp' ? 'last' : 'first')
    },
  }
  return (
    <>
      {compact ? (
        <Button {...props} variant="ghost" className="server-action" title={label} aria-label={label}>
          <Icon size={15} aria-hidden />
        </Button>
      ) : (
        <IconButton {...props} className="hosted-action" label={label}>
          <Icon size={18} aria-hidden />
        </IconButton>
      )}
      {focus && (
        <AnchoredPopover id={id} label={menuLabel} anchor={anchor} side="below-end" onDismiss={dismiss} menuFocus={focus}>
          <CloseMenu value={() => dismiss(true)}>{children}</CloseMenu>
        </AnchoredPopover>
      )}
    </>
  )
}
