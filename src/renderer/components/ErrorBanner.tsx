import { useState } from 'react'

import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import { CircleAlert, ClipboardCopy, SquareTerminal, X } from 'lucide-react'
import { toast } from 'sonner'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { Button, IconButton } from './ui/Button'

export async function copyDiagnostics(bridge: LauncherBridge, toasterId?: string) {
  const result = await invoke(() => bridge.diag.collect())
  if (!result.ok) return result
  try {
    await navigator.clipboard.writeText(result.value)
    toast.success(t('diag.copied'), toasterId ? { toasterId } : undefined)
    return result
  } catch {
    return null
  }
}

export function ErrorBanner({
  error,
  bridge,
  showRecovery,
  onRecover,
  onDetails,
  onDismiss,
}: {
  error: PublicError
  bridge: LauncherBridge
  showRecovery: boolean
  onRecover(): void
  onDetails(): void
  /** Omitted for problems that closing the banner cannot fix (e.g. the version list is missing). */
  onDismiss?: (() => void) | undefined
}) {
  const [copyFailed, setCopyFailed] = useState(false)
  const { title, hint, action } = errorCopy(error)
  return (
    <section className="mx-[var(--window-gutter)] mb-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-danger bg-panel px-4 py-2 min-[900px]:flex-nowrap">
      <div role="alert" className="flex min-w-0 flex-1 items-start gap-3">
        <CircleAlert size={20} aria-hidden className="mt-0.5 shrink-0 text-danger-text" />
        <div>
          <p className="font-semibold">{title}</p>
          <p className="text-sm text-text-soft">{hint}</p>
        </div>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        {showRecovery && action && (
          <Button variant="primary" className="px-3 text-sm" onClick={onRecover}>
            {action}
          </Button>
        )}
        <IconButton label={t('error.details')} tooltip="top" onClick={onDetails}>
          <SquareTerminal size={18} strokeWidth={1.8} aria-hidden />
        </IconButton>
        <IconButton
          label={t('diag.copy')}
          tooltip="top"
          onClick={async () => {
            const result = await copyDiagnostics(bridge)
            setCopyFailed(!result?.ok)
          }}
        >
          <ClipboardCopy size={18} strokeWidth={1.8} aria-hidden />
        </IconButton>
        {onDismiss && (
          <IconButton label={t('common.close')} tooltip="top" onClick={onDismiss}>
            <X size={18} aria-hidden />
          </IconButton>
        )}
      </div>
      {copyFailed && (
        <p role="alert" className="text-sm text-danger-text">
          {t('diag.failed')}
        </p>
      )}
    </section>
  )
}
