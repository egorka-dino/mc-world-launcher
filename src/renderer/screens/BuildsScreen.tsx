import { Check, LoaderCircle, RotateCw } from 'lucide-react'
import type { ErrorCode } from '@shared/errors'
import type { InstallStatus } from '@shared/lifecycle'
import type { VersionList } from '@shared/versions'
import { StatusIcon } from '../components/Status'
import { Button } from '../components/ui/Button'
import { InstallStatusLabel, VersionIcon, versionLoader } from '../components/VersionSelect'
import { t } from '../i18n/t'

export function BuildsScreen({
  versions,
  error,
  selected,
  install,
  disabled,
  onSelect,
  onRefresh,
}: {
  versions: VersionList | undefined
  error: ErrorCode | undefined
  selected: string
  install: InstallStatus
  disabled: boolean
  onSelect(id: string): void
  onRefresh(): void
}) {
  return (
    <div className="workspace-page">
      <h1>{t('nav.builds')}</h1>
      {error ? (
        <div className="workspace-state" role="alert">
          <p>{t('builds.failed')}</p>
          <Button onClick={onRefresh}>
            <RotateCw aria-hidden size={16} />
            {t('action.retry')}
          </Button>
        </div>
      ) : !versions ? (
        <p className="workspace-state" role="status">
          <StatusIcon icon={LoaderCircle} spin tone="busy" size={22} label={t('builds.loading')} />
        </p>
      ) : versions.items.length === 0 ? (
        <p className="workspace-state">{t('builds.empty')}</p>
      ) : (
        <ul className="workspace-panel version-list" aria-label={t('nav.builds')}>
          {versions.items.map((item) => {
            const active = selected === item.id
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className="workspace-option"
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => {
                    if (!active) onSelect(item.id)
                  }}
                >
                  <VersionIcon />
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate">{item.id}</strong>
                    <small>
                      {versionLoader(item.id)}{' '}
                      <InstallStatusLabel install={active ? install : item.install} unverified={!item.supported} />
                    </small>
                  </span>
                  {active && <Check size={18} aria-hidden />}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function CatalogScreen() {
  return (
    <div className="workspace-page">
      <h1>{t('nav.catalog')}</h1>
      <p className="workspace-state">{t('catalog.unavailable')}</p>
    </div>
  )
}
