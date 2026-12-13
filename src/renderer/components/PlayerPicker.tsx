import { useId, useRef, useState } from 'react'
import { Check, ChevronUp, LogOut, Pencil, X } from 'lucide-react'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type { SessionSummary, WorldAccount } from '@shared/session'
import logo from '../assets/logo.png'
import { invoke } from '../bridge'
import { McWorldSignInDialog } from './McWorldSignInDialog'
import { DefaultHead, HeadImage, PlayerHead } from './PlayerHead'
import { errorCopy, t } from '../i18n/t'
import { Button, IconButton } from './ui/Button'
import { AnchoredPopover } from './ui/AnchoredPopover'

function accountStatus(account: WorldAccount) {
  if (account.needsLogin) return t('accounts.needsLogin')
  if (account.nickname === null) return t('accounts.noNickname')
  return account.displayName
}

/** A saved account still holds a session (a network hiccup keeps it usable offline); only signing out or expiry ends it. */
export function hasMcWorldSession(session: SessionSummary | undefined): boolean {
  return session?.accounts?.some((account) => !account.needsLogin || account.offlineFallback === true) ?? false
}

export function PlayerPicker({
  bridge,
  session,
  accountHead = null,
  disabled,
  onEdit,
}: {
  bridge: LauncherBridge
  session: SessionSummary | undefined
  accountHead?: string | null
  disabled: boolean
  onEdit(): void
}) {
  const id = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [addingAccount, setAddingAccount] = useState(false)
  const [busy, setBusy] = useState<'login' | 'change'>()
  const [message, setMessage] = useState<string>()
  const active = session?.accounts?.find((account) => account.id === session.activeAccountId)
  const nickname = session?.nickname ?? active?.displayName ?? t('error.enterNickname')

  function close(restoreFocus: boolean) {
    if (busy) return
    if (restoreFocus) anchor.current?.focus()
    setOpen(false)
  }

  async function run(action: () => Promise<IpcResult<unknown>>, kind: 'login' | 'change', dismiss = true) {
    setBusy(kind)
    setMessage(undefined)
    const result = await invoke(action)
    setBusy(undefined)
    if (result.ok) {
      if (dismiss) close(true)
    } else {
      const { title, hint } = errorCopy(result.error)
      setMessage(result.error.code === 'CANCELLED' ? t('accounts.cancelled') : `${title}. ${hint}`)
    }
  }

  return (
    <div className="min-w-0">
      <Button
        ref={anchor}
        variant="ghost"
        className="profile-trigger"
        aria-label={`${t('accounts.title')}: ${nickname}`}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        title={nickname}
        onClick={() => {
          if (open) close(true)
          else {
            setMessage(undefined)
            setOpen(true)
          }
        }}
      >
        <HeadImage src={accountHead} size={34} />
        <span className="bottom-label">
          <strong>{nickname}</strong>
          <small>
            {active ? accountStatus(active) : t('profile.local')}
          </small>
        </span>
        <ChevronUp size={16} aria-hidden />
      </Button>
      {open && (
        <AnchoredPopover id={id} label={t('accounts.title')} anchor={anchor} side="above" onDismiss={close}>
          <div className="popover-heading">
            <h2>{t('accounts.title')}</h2>
            <IconButton label={t('common.close')} onClick={() => close(true)} disabled={Boolean(busy)}>
              <X size={17} aria-hidden />
            </IconButton>
          </div>
          <ul aria-busy={Boolean(busy)}>
            <li>
              {active ? (
                <button
                  type="button"
                  className="workspace-option"
                  title={t('session.offlineHint')}
                  disabled={Boolean(busy) || disabled}
                  onClick={() => void run(() => bridge.session.selectAccount(null), 'change')}
                >
                  <DefaultHead size={30} />
                  <span className="bottom-label flex-1">
                    <strong>{t('accounts.offline')}</strong>
                    <small>{t('session.offline')}</small>
                  </span>
                </button>
              ) : (
                <div className="workspace-option selected" title={t('session.offlineHint')}>
                  <DefaultHead size={30} />
                  <span className="bottom-label flex-1">
                    <strong>{nickname}</strong>
                    <small>{t('session.offline')}</small>
                  </span>
                  <Check size={18} aria-hidden />
                </div>
              )}
            </li>
            {session?.accounts?.map((account) => (
              <li key={account.id}>
                <button
                  type="button"
                  className="workspace-option"
                  aria-pressed={account.id === active?.id}
                  disabled={Boolean(busy) || disabled}
                  onClick={() => void run(() => bridge.session.selectAccount(account.id), 'change')}
                >
                  {account.id === active?.id
                    ? <HeadImage src={accountHead} size={30} />
                    : <PlayerHead nickname={account.nickname} size={30} />}
                  <span className="bottom-label flex-1">
                    <strong>{account.nickname ?? account.displayName}</strong>
                    <small className={account.needsLogin || account.nickname === null ? 'text-accent-2!' : undefined}>
                      {accountStatus(account)}
                    </small>
                  </span>
                  {account.id === active?.id && <Check size={18} aria-hidden />}
                </button>
              </li>
            ))}
          </ul>
          {!active ? (
            <button
              type="button"
              className="workspace-option"
              data-action="edit-nickname"
              disabled={disabled || !session}
              onClick={() => {
                close(true)
                onEdit()
              }}
            >
              <Pencil size={17} aria-hidden />
              {t(session?.nickname ? 'error.editNickname' : 'error.enterNickname')}
            </button>
          ) : busy === 'login' ? (
            <Button onClick={() => void invoke(bridge.session.cancelSignIn)}>{t('nick.cancel')}</Button>
          ) : (
            <div className="grid gap-1">
              {active.needsLogin && (
                <Button
                  disabled={Boolean(busy) || disabled}
                  onClick={() => void run(() => bridge.session.signIn(active.id), 'login')}
                >
                  {t('accounts.reauth')}
                </Button>
              )}
              {active.nickname === null && !active.needsLogin && (
                <>
                  <Button
                    disabled={Boolean(busy) || disabled}
                    onClick={() => void run(bridge.session.openProfile, 'change', false)}
                  >
                    {t('accounts.chooseNickname')}
                  </Button>
                  <Button
                    disabled={Boolean(busy) || disabled}
                    onClick={() => void run(bridge.session.recheck, 'change', false)}
                  >
                    {t('accounts.recheck')}
                  </Button>
                </>
              )}
              <div className="flex justify-end">
                <IconButton
                  label={t('accounts.signOut')}
                  tooltip="top"
                  disabled={Boolean(busy) || disabled}
                  onClick={() => void run(() => bridge.session.signOut(active.id), 'change', false)}
                >
                  <LogOut size={17} strokeWidth={1.8} aria-hidden />
                </IconButton>
              </div>
            </div>
          )}
          {busy !== 'login' && !hasMcWorldSession(session) && (
            <button
              type="button"
              className="workspace-option"
              aria-haspopup="dialog"
              disabled={Boolean(busy) || disabled || !session}
              onClick={() => {
                close(true)
                setAddingAccount(true)
              }}
            >
              <img src={logo} alt="" width={18} height={18} />
              {t('accounts.add')}
            </button>
          )}
          {busy === 'login' && <p role="status">{t('accounts.signingIn')}</p>}
          {message && (
            <p className="px-2 text-danger-text" role="alert">
              {message}
            </p>
          )}
        </AnchoredPopover>
      )}
      {addingAccount && (
        <McWorldSignInDialog bridge={bridge} disabled={disabled} onDismiss={() => setAddingAccount(false)} />
      )}
    </div>
  )
}
