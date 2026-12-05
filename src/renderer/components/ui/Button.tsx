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
  label: string
  shortcut?: string | undefined
}

export function IconButton({ label, shortcut, ...props }: IconButtonProps) {
  const tooltipId = useId()
  return (
    <span className="group relative inline-flex">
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
        className="pointer-events-none absolute top-full right-0 z-30 mt-1 hidden gap-3 whitespace-nowrap rounded-sm border border-border bg-panel-2 px-2 py-1 text-[13px] text-text shadow-[0_12px_32px_#0007] group-hover:flex group-has-[:focus-visible]:flex"
      >
        {label} {shortcut && <span className="text-text-soft">{shortcut}</span>}
      </span>
    </span>
  )
}
