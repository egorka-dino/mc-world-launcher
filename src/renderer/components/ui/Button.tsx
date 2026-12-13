import { useId } from 'react'
import type { ComponentProps } from 'react'
import { clsx } from 'clsx'

interface ButtonProps extends ComponentProps<'button'> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  size?: 'default' | 'play' | 'icon'
}

export function Button({
  variant = 'default',
  size = 'default',
  className,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={clsx(
        'ui-button',
        variant !== 'default' && `ui-button-${variant}`,
        size !== 'default' && `ui-button-${size}`,
        className,
      )}
      {...props}
    />
  )
}

interface IconButtonProps extends Omit<ButtonProps, 'size' | 'aria-label'> {
  /** The button's accessible name, shown as its tooltip on hover and keyboard focus. */
  label: string
  shortcut?: string | undefined
  /** Where the tooltip opens; `top` for buttons near the bottom edge of a panel. */
  tooltip?: 'bottom' | 'top'
  /** Positions the button (the tooltip anchors to this wrapper). */
  wrapperClassName?: string | undefined
}

export function IconButton({ label, shortcut, tooltip = 'bottom', wrapperClassName, ...props }: IconButtonProps) {
  const tooltipId = useId()
  return (
    <span className={clsx('group relative inline-flex', wrapperClassName)}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        aria-describedby={shortcut ? tooltipId : undefined}
        {...props}
      />
      <span
        id={tooltipId}
        role="tooltip"
        className={clsx(
          'pointer-events-none absolute right-0 z-30 hidden gap-3 whitespace-nowrap rounded-sm border border-border bg-panel-2 px-2 py-1 text-[13px] text-text shadow-[0_12px_32px_#0007] group-hover:flex group-has-[:focus-visible]:flex',
          tooltip === 'top' ? 'bottom-full mb-1' : 'top-full mt-1',
        )}
      >
        {label} {shortcut && <span className="text-text-soft">{shortcut}</span>}
      </span>
    </span>
  )
}
