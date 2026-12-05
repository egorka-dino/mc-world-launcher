import { useEffect, useId, useRef, useState } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import googleIcon from '../../../design/assets/google.svg'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { Button, IconButton } from './ui/Button'
import { Overlay } from './ui/Overlay'

export function GoogleSignInDialog({
  bridge,
  disabled,
  onDismiss,
}: {
  bridge: LauncherBridge
  disabled: boolean
  onDismiss(): void
}) {
  const id = useId()
  const submitButton = useRef<HTMLButtonElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const inFlight = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<PublicError>()

  useEffect(() => {
    if (pending) cancelButton.current?.focus()
    else if (error) submitButton.current?.focus()
  }, [pending, error])

  async function signIn() {
    if (inFlight.current || disabled) return
    inFlight.current = true
    setError(undefined)
    setPending(true)
    const result = await invoke(() => bridge.session.signIn(null))
    inFlight.current = false
    setPending(false)
    if (result.ok) onDismiss()
    else setError(result.error)
  }

  async function cancelSignIn() {
    const result = await invoke(bridge.session.cancelSignIn)
    if (!result.ok && inFlight.current) setError(result.error)
  }

  function dismiss() {
    if (!inFlight.current) onDismiss()
  }

  const issue = error && errorCopy(error)
  return (
    <Overlay
      className="w-[475px] p-[19px]"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-intro`}
      initialFocus={submitButton}
      onDismiss={dismiss}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id={`${id}-title`} className="text-[22px] font-semibold">
          {t('accounts.googleTitle')}
        </h2>
        <IconButton label={t('common.close')} onClick={dismiss} disabled={pending}>
          <X size={18} aria-hidden />
        </IconButton>
      </div>
      <p id={`${id}-intro`} className="rounded-[var(--radius)] border border-border px-3 py-2 text-text-soft">
        {t('accounts.googleIntro')}
      </p>
      {issue && (
        <p
          className="mt-3 rounded-[var(--radius)] border border-danger px-3 py-2 text-danger-text"
          role="alert"
        >
          {error.code === 'CANCELLED' ? t('accounts.cancelled') : `${issue.title}. ${issue.hint}`}
        </p>
      )}
      {pending ? (
        <div className="grid justify-items-center gap-3 py-6">
          <div className="grid justify-items-center gap-2 font-semibold" role="status">
            <LoaderCircle className="animate-spin text-accent-3" size={18} aria-hidden />
            {t('accounts.signingIn')}
          </div>
          <Button ref={cancelButton} onClick={() => void cancelSignIn()}>
            {t('action.cancel')}
          </Button>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button onClick={dismiss}>{t('nick.cancel')}</Button>
          <Button ref={submitButton} variant="primary" onClick={() => void signIn()} disabled={disabled}>
            <img src={googleIcon} alt="" width={18} height={18} />
            {t(error ? 'action.retry' : 'accounts.googleContinue')}
          </Button>
        </div>
      )}
    </Overlay>
  )
}
