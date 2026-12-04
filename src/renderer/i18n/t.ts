import type { ErrorParams, PublicError } from '@shared/errors'
import { errorsRu, ru } from './ru'

function interpolate(text: string, params: ErrorParams) {
  return text.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? ru['common.empty']))
}

export function t(key: keyof typeof ru, params: ErrorParams = {}) {
  const template = ru[key]
  if (template === undefined && import.meta.env.DEV) throw new Error(`Missing translation: ${key}`)
  return interpolate(template ?? key, params)
}

export function errorCopy(error: PublicError) {
  const [title, hint, action] = errorsRu[error.code]
  return {
    title: interpolate(title, error.params ?? {}),
    hint: interpolate(hint, error.params ?? {}),
    action,
  }
}
