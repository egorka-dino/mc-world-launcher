import { WifiOff } from 'lucide-react'
import { t } from '../i18n/t'

export function OfflineBanner() {
  return (
    <div
      role="status"
      className="mx-[var(--window-gutter)] mb-3 flex min-h-12 shrink-0 items-center gap-3 rounded-lg border border-accent-2 bg-panel px-4 py-2 text-accent-2"
    >
      <WifiOff size={20} aria-hidden className="shrink-0" />
      {t('offline.banner')}
    </div>
  )
}
