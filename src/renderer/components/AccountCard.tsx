import { useId } from 'react'
import type { ReactNode } from 'react'
import { User } from 'lucide-react'
import type { WorldAccount } from '@shared/session'
import { Input } from './ui/Input'
import { DefaultHead, PlayerHead } from './PlayerHead'
import { t } from '../i18n/t'

export function AccountCard({
  draft,
  disabled,
  invalid,
  onChange,
  onBlur,
  active,
  picker,
  nicknameActions,
}: {
  draft: string
  disabled: boolean
  invalid: boolean
  onChange(next: string): void
  onBlur(): void
  active?: WorldAccount | undefined
  picker?: ReactNode
  nicknameActions?: ReactNode
}) {
  const id = useId()
  const hint = `${id}-hint`
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <label className="text-sm leading-[1.3] font-medium" htmlFor={id}>{t('profile.label')}</label>
        {picker}
      </div>
      <div className="relative min-w-0">
        <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2">
          {active ? <PlayerHead key={active.nickname ?? ''} nickname={active.nickname} size={24} /> : <DefaultHead size={24} />}
        </span>
        <Input
          id={id}
          className="pl-11!"
          value={draft}
          disabled={disabled}
          readOnly={Boolean(active)}
          aria-invalid={invalid}
          aria-describedby={hint}
          placeholder={active ? t('common.empty') : t('profile.placeholder')}
          title={active ? undefined : t('session.offlineHint')}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
      </div>
      {/* One fixed line, always reserved: typing a valid or invalid name never moves the layout. */}
      <div
        id={hint}
        className={`h-[18px] overflow-hidden text-[13px] leading-[18px] whitespace-nowrap ${invalid ? 'text-danger-text' : 'text-text-soft'}`}
      >
        {active ? (
          <span role="status" className="block truncate">
            {active.needsLogin ? t('accounts.needsLogin') : active.nickname === null ? t('accounts.nicknameMissing') : active.displayName}
          </span>
        ) : invalid ? (
          t('profile.short')
        ) : draft === '' ? null : (
          <span className="flex items-center gap-1.5">
            <User size={14} className="text-accent" aria-hidden />
            {t('session.offline')}
          </span>
        )}
      </div>
      {nicknameActions}
    </div>
  )
}
