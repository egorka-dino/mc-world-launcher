import type { PublicError } from '@shared/errors'
import { errorCopy } from '../i18n/t'

export function ErrorLine({ error }: { error: PublicError | undefined }) {
  if (!error) return null
  const copy = errorCopy(error)
  return (
    <p role="alert" className="text-sm text-danger-text" title={error.details}>
      <strong>{copy.title}.</strong> {copy.hint}
    </p>
  )
}
