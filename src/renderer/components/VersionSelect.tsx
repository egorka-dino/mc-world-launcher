import { useId, useRef, useState } from 'react'
import type { InstallStatus } from '@shared/lifecycle'
import type { VersionItem } from '@shared/versions'
import { skinsSupported } from '@shared/skins'
import { Check, ChevronUp, Layers, LoaderCircle, X } from 'lucide-react'
import { t } from '../i18n/t'
import { Status } from './Status'
import { Button, IconButton } from './ui/Button'
import { AnchoredPopover } from './ui/AnchoredPopover'

export const installLabels = {
  installed: 'version.installed',
  missing: 'version.missing',
  partial: 'version.partial',
  unknown: 'version.unknown',
} as const

const installTones = { installed: 'ok', missing: 'idle', partial: 'warn', unknown: 'idle' } as const

export function InstallStatusLabel({ install }: { install: InstallStatus }) {
  return <Status tone={installTones[install]}>{t(installLabels[install])}</Status>
}

export function versionLoader(id: string) {
  return skinsSupported(id) ? 'Fabric' : 'Vanilla'
}

export function VersionIcon() {
  return (
    <span aria-hidden className="launcher-tile">
      <Layers size={16} strokeWidth={1.8} />
    </span>
  )
}

export function VersionSelect({
  items,
  selected,
  install,
  disabled,
  checking = false,
  error,
  onChange,
}: {
  items: VersionItem[]
  selected: string
  install: InstallStatus
  disabled: boolean
  /** The selected version's files are being checked. */
  checking?: boolean
  /** Why no version list is available (shown instead of the version metadata). */
  error?: string | undefined
  onChange(value: string): void
}) {
  const id = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const available = items.length > 0
  const label = available ? selected : t('common.empty')
  const unverified = items.find((item) => item.id === selected)?.supported === false
  const meta = error
    ? error
    : checking
      ? t('version.checking')
      : available
        ? `${versionLoader(selected)} · ${t(unverified ? 'version.unverified' : installLabels[install])}`
        : t('version.label')

  function close(restoreFocus: boolean) {
    if (restoreFocus) anchor.current?.focus()
    setOpen(false)
  }

  return (
    <>
      <Button
        ref={anchor}
        className="version-trigger"
        aria-disabled={!available || disabled}
        aria-label={`${t('version.label')}: ${label}, ${meta}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (open) close(true)
          else if (available && !disabled) setOpen(true)
        }}
      >
        <VersionIcon />
        <span className="bottom-label flex-1">
          <strong>{label}</strong>
          <small className={error ? 'version-error' : unverified && !checking ? 'version-unverified' : undefined}>
            {checking && !error && <LoaderCircle size={12} className="animate-spin" aria-hidden />}
            {meta}
          </small>
        </span>
        <ChevronUp size={16} aria-hidden />
      </Button>
      {open && (
        <AnchoredPopover id={id} label={t('version.label')} anchor={anchor} side="above" onDismiss={close}>
          <div className="popover-heading">
            <h2>{t('nav.builds')}</h2>
            <IconButton label={t('common.close')} onClick={() => close(true)}>
              <X size={17} aria-hidden />
            </IconButton>
          </div>
          <ul>
            {items.map((item) => {
              const active = item.id === selected
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="workspace-option"
                    aria-pressed={active}
                    disabled={disabled}
                    onClick={() => {
                      close(true)
                      if (!active) onChange(item.id)
                    }}
                  >
                    <VersionIcon />
                    <span className="bottom-label flex-1">
                      <strong>{item.id}</strong>
                      <small>
                        {versionLoader(item.id)} ·{' '}
                        {t(
                          item.supported
                            ? installLabels[active ? install : item.install]
                            : 'version.unverified',
                        )}
                      </small>
                    </span>
                    {active && <Check size={16} aria-hidden />}
                  </button>
                </li>
              )
            })}
          </ul>
        </AnchoredPopover>
      )}
    </>
  )
}
