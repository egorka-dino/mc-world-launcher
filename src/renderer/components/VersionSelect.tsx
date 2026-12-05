import { useId } from 'react'
import type { InstallStatus } from '@shared/lifecycle'
import type { VersionItem } from '@shared/versions'
import { ChevronDown } from 'lucide-react'
import { t } from '../i18n/t'
import { Status } from './Status'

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

export function VersionSelect({
  items,
  selected,
  install,
  disabled,
  showMeta,
  onChange,
}: {
  items: VersionItem[]
  selected: string
  install: InstallStatus
  disabled: boolean
  showMeta: boolean
  onChange(value: string): void
}) {
  const id = useId()
  const selectedItem = items.find((item) => item.id === selected)
  const meta =
    selectedItem && (!selectedItem.supported || (install !== 'unknown' && install !== 'partial'))
      ? t(selectedItem.supported ? installLabels[install] : 'version.unverified')
      : undefined
  const unavailable = disabled || items.length === 0
  return (
    <>
      <label htmlFor={id} className="flex min-h-7 items-center text-sm leading-[1.3] font-medium">
        {t('version.label')}
      </label>
      <div className="relative min-w-0">
        <select
          id={id}
          className="ui-input appearance-none pr-9 text-base text-transparent!"
          value={selectedItem ? selected : ''}
          disabled={unavailable}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          {!selectedItem && (
            <option value="" disabled className="text-muted">
              {t('common.empty')}
            </option>
          )}
          {items.map((item) => (
            <option key={item.id} value={item.id} className={item.supported ? 'text-text' : 'text-accent-2'}>
              {item.id} ·{' '}
              {item.supported
                ? t(installLabels[item.id === selected ? install : item.install])
                : t('version.unverified')}
            </option>
          ))}
        </select>
        <span
          aria-hidden
          className={`pointer-events-none absolute inset-y-0 right-9 left-3 flex items-center justify-between gap-2 ${unavailable ? 'opacity-50' : ''}`}
        >
          <span className="truncate">{selectedItem?.id ?? t('common.empty')}</span>
          {showMeta && meta && (
            <span
              className={`truncate text-[13px] ${selectedItem?.supported ? 'text-text-soft' : 'text-accent-2'}`}
            >
              {meta}
            </span>
          )}
        </span>
        <ChevronDown
          size={16}
          aria-hidden
          className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted"
        />
      </div>
    </>
  )
}
