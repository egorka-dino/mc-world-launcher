import { useId } from 'react'
import { User } from 'lucide-react'
import { Input } from './ui/Input'
import { t } from '../i18n/t'

export function AccountCard({
  draft,
  disabled,
  invalid,
  onChange,
  onBlur,
}: {
  draft: string
  disabled: boolean
  invalid: boolean
  onChange(next: string): void
  onBlur(): void
}) {
  const id = useId()
  const hint = `${id}-hint`
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="text-sm leading-[1.3] font-medium" htmlFor={id}>
        {t('profile.label')}
      </label>
      <Input
        id={id}
        value={draft}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={hint}
        placeholder={t('profile.placeholder')}
        title={t('session.offlineHint')}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
      {/* One fixed line, always reserved: typing a valid or invalid name never moves the layout. */}
      <div
        id={hint}
        className={`h-[18px] overflow-hidden text-[13px] leading-[18px] whitespace-nowrap ${invalid ? 'text-danger-text' : 'text-text-soft'}`}
      >
        {invalid ? (
          t('profile.short')
        ) : draft === '' ? null : (
          <span className="flex items-center gap-1.5">
            <User size={14} className="text-accent" aria-hidden />
            {t('session.offline')}
          </span>
        )}
      </div>
    </div>
  )
}
