import { useState } from 'react'
import { UserRound } from 'lucide-react'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type { WorldAccount } from '@shared/session'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { Button } from './ui/Button'

/** Why Play is unavailable for the active MC World account, with the actions that fix it. */
export function accountBlockReason(account: WorldAccount | undefined): string | undefined {
  if (!account) return undefined
  if (account.needsLogin && !account.offlineFallback) return t('accounts.reauthNeeded')
  if (account.nickname === null) return t('accounts.nicknameMissing')
  return undefined
}

export function AccountNotice({
  id,
  bridge,
  account,
  disabled,
  perform,
}: {
  id: string
  bridge: LauncherBridge
  account: WorldAccount
  disabled: boolean
  perform(action: () => Promise<IpcResult<unknown>>): Promise<void>
}) {
  const [signingIn, setSigningIn] = useState(false)
  const [message, setMessage] = useState<string>()
  const reason = accountBlockReason(account)
  if (!reason) return null
  const reauth = account.needsLogin && !account.offlineFallback

  async function signIn() {
    setSigningIn(true)
    setMessage(undefined)
    const result = await invoke(() => bridge.session.signIn(account.id))
    setSigningIn(false)
    if (!result.ok) {
      const { title, hint } = errorCopy(result.error)
      setMessage(result.error.code === 'CANCELLED' ? t('accounts.cancelled') : `${title}. ${hint}`)
    }
  }

  return (
    <section className="account-notice" aria-labelledby={id}>
      <UserRound size={20} aria-hidden className="shrink-0 text-accent-2" />
      <div className="min-w-0 flex-1">
        <p id={id} className="font-semibold">
          {reason}
        </p>
        {signingIn && (
          <p className="text-sm text-text-soft" role="status">
            {t('accounts.signingIn')}
          </p>
        )}
        {message && (
          <p className="text-sm text-danger-text" role="alert">
            {message}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {reauth ? (
          signingIn ? (
            <Button className="px-3 text-sm" onClick={() => void invoke(bridge.session.cancelSignIn)}>
              {t('action.cancel')}
            </Button>
          ) : (
            <Button variant="primary" className="px-3 text-sm" disabled={disabled} onClick={() => void signIn()}>
              {t('accounts.reauth')}
            </Button>
          )
        ) : (
          <>
            <Button
              variant="primary"
              className="px-3 text-sm"
              disabled={disabled}
              onClick={() => void perform(bridge.session.openProfile)}
            >
              {t('accounts.chooseNickname')}
            </Button>
            <Button className="px-3 text-sm" disabled={disabled} onClick={() => void perform(bridge.session.recheck)}>
              {t('accounts.recheck')}
            </Button>
          </>
        )}
      </div>
    </section>
  )
}
