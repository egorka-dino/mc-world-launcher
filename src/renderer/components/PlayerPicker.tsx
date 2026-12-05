import { useId, useRef, useState } from 'react'
import { Check, ChevronDown, X } from 'lucide-react'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type { SessionSummary } from '@shared/session'
import { invoke } from '../bridge'
import { DefaultHead, PlayerHead } from './PlayerHead'
import { errorCopy, t } from '../i18n/t'
import { Button, IconButton } from './ui/Button'
import { Overlay } from './ui/Overlay'

export function PlayerPicker({ bridge, session, disabled }: {
  bridge: LauncherBridge
  session: SessionSummary
  disabled: boolean
}) {
  const title = useId()
  const selectedButton = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<'login' | 'change'>()
  const [message, setMessage] = useState<string>()
  const active = session.accounts?.find((account) => account.id === session.activeAccountId)

  async function run(action: () => Promise<IpcResult<void>>, kind: 'login' | 'change', close = true) {
    setBusy(kind)
    setMessage(undefined)
    const result = await invoke(action)
    setBusy(undefined)
    if (result.ok) {
      if (close) setOpen(false)
    } else {
      const { title, hint } = errorCopy(result.error)
      setMessage(result.error.code === 'CANCELLED' ? t('accounts.cancelled') : `${title}. ${hint}`)
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        className="h-7! min-h-0! gap-1 px-1!"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => { setMessage(undefined); setOpen(true) }}
      >
        {t('accounts.title')} <ChevronDown size={16} aria-hidden />
      </Button>
      {open && (
        <Overlay aria-labelledby={title} initialFocus={selectedButton} className="w-[420px]" onDismiss={() => { if (!busy) setOpen(false) }}>
          <div className="flex items-center justify-between gap-3 px-5 py-2">
            <h2 id={title} className="text-xl font-semibold">{t('accounts.title')}</h2>
            <IconButton label={t('accounts.close')} onClick={() => setOpen(false)} disabled={Boolean(busy)}>
              <X size={20} aria-hidden />
            </IconButton>
          </div>
          <ul className="max-h-60 space-y-1 overflow-y-auto px-5 pb-3" aria-busy={Boolean(busy)}>
            {(session.accounts ?? []).map((account) => (
              <li key={account.id}>
                <Button
                  className="h-auto! w-full justify-start gap-3 px-3 py-2 text-left"
                  aria-pressed={account.id === active?.id}
                  ref={account.id === active?.id ? selectedButton : undefined}
                  disabled={Boolean(busy) || disabled}
                  onClick={() => void run(() => bridge.session.selectAccount(account.id), 'change')}
                >
                  <PlayerHead nickname={account.nickname} size={32} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{account.displayName}</span>
                    <span className="block truncate text-[13px] text-text-soft">
                      {account.needsLogin ? t('accounts.needsLogin') : account.nickname ?? t('accounts.nicknameMissing')}
                    </span>
                  </span>
                  {account.id === active?.id && <Check size={18} className="text-accent" aria-hidden />}
                </Button>
              </li>
            ))}
            <li>
              <Button
                className="w-full justify-start gap-3 px-3 text-left"
                aria-pressed={!active}
                ref={!active ? selectedButton : undefined}
                disabled={Boolean(busy) || disabled}
                onClick={() => void run(() => bridge.session.selectAccount(null), 'change')}
              >
                <DefaultHead size={32} />
                <span className="min-w-0 flex-1">{t('accounts.offline')}</span>
                {!active && <Check size={18} className="text-accent" aria-hidden />}
              </Button>
            </li>
          </ul>
          {message && <p className="px-5 pb-3 text-sm text-danger-text" role="alert">{message}</p>}
          {busy === 'login' && <p className="px-5 pb-3 text-sm text-text-soft" role="status">{t('accounts.signingIn')}</p>}
          <div className="flex flex-wrap gap-2 border-t border-border px-5 py-3">
            {busy === 'login' ? (
              <Button onClick={() => void invoke(bridge.session.cancelSignIn)}>{t('nick.cancel')}</Button>
            ) : (
              <>
                <Button variant="primary" disabled={Boolean(busy) || disabled}
                  onClick={() => void run(() => bridge.session.signIn(null), 'login')}>
                  {t('accounts.add')}
                </Button>
                {active?.needsLogin && (
                  <Button disabled={Boolean(busy) || disabled} onClick={() => void run(() => bridge.session.signIn(active.id), 'login')}>
                    {t('accounts.reauth')}
                  </Button>
                )}
                {active && (
                  <Button variant="ghost" className="ml-auto" disabled={Boolean(busy) || disabled}
                    onClick={() => void run(() => bridge.session.signOut(active.id), 'change', false)}>
                    {t('accounts.signOut')}
                  </Button>
                )}
              </>
            )}
          </div>
        </Overlay>
      )}
    </>
  )
}
