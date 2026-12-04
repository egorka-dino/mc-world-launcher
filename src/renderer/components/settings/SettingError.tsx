import type { PublicError } from '@shared/errors'
import { errorCopy } from '../../i18n/t'

export function SettingError({ error, id }: { error: PublicError | undefined; id?: string }) {
  if (!error) return null
  const { title, hint } = errorCopy(error)
  return (
    <p id={id} role="alert" className="text-sm text-danger-text">
      <strong className="font-semibold">{title}.</strong> {hint}
    </p>
  )
}
