import { useId, useState } from 'react'
import type { ConfigField, ConfigFormat } from '@shared/configs'
import { readValues, setValue } from '@shared/configText'
import type { ConfigValue } from '@shared/configText'
import { t } from '../../i18n/t'
import { Input } from '../ui/Input'

const isOn = (value: unknown): boolean => value === true || (typeof value === 'string' && /^(?:true|yes|on)$/i.test(value))
const show = (value: unknown): string => (Array.isArray(value) ? value.map(String).join('\n') : value === null || value === undefined || typeof value === 'object' ? '' : String(value as string))

/** What the words in the field mean, or what is wrong with them. */
export function parseField(field: ConfigField, raw: string, was: unknown): { value: ConfigValue } | { problem: string } {
  const { type, min, max } = field
  if (type === 'list') {
    const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean)
    // A list of numbers stays one.
    return { value: Array.isArray(was) && was.length > 0 && was.every((item) => typeof item === 'number') && lines.every((line) => line !== '' && Number.isFinite(Number(line))) ? lines.map(Number) : lines }
  }
  if (type === 'enum') return { value: field.options?.find((option) => String(option) === raw) ?? raw }
  if (type !== 'number' && type !== 'integer') return { value: raw }
  const value = Number(raw.trim().replace(',', '.'))
  if (!raw.trim() || !Number.isFinite(value)) return { problem: t('configs.needNumber') }
  if (type === 'integer' && !Number.isSafeInteger(value)) return { problem: t('configs.needInteger') }
  if (min !== undefined && value < min) return { problem: t('configs.min', { min }) }
  if (max !== undefined && value > max) return { problem: t('configs.max', { max }) }
  return { value }
}

function Field({ field, value, onValue }: {
  field: ConfigField
  /** undefined — the file does not have it. */
  value: unknown
  /** Returns whether the text of the file could be changed. */
  onValue(value: ConfigValue): boolean
}) {
  const id = useId(), { type, label, help } = field
  const initial = type === 'list' && typeof value === 'string' ? value.split(',').join('\n') : show(value)
  const [raw, setRaw] = useState(initial)
  const [problem, setProblem] = useState<string>()
  const described = [help && `${id}-help`, problem && `${id}-problem`].filter(Boolean).join(' ') || undefined
  const common = { id, 'aria-describedby': described, 'aria-invalid': problem !== undefined }

  function change(next: string) {
    setRaw(next)
    const parsed = parseField(field, next, value)
    setProblem('problem' in parsed ? parsed.problem : onValue(parsed.value) ? undefined : t('configs.byHand'))
  }
  const placeholder = show(field.default)
  return (
    <div className="config-field" data-type={type}>
      <label htmlFor={id}>{label}</label>
      {type === 'boolean' ? (
        <input {...common} type="checkbox" role="switch" className="addon-switch" checked={isOn(value ?? field.default)} onChange={(event) => setProblem(onValue(event.target.checked) ? undefined : t('configs.byHand'))} />
      ) : type === 'enum' ? (
        <select {...common} className="ui-input" value={value === undefined ? placeholder : raw} onChange={(event) => change(event.target.value)}>
          {/* The file may have something the author has not foreseen. */}
          {[...new Set([value === undefined ? placeholder : raw, ...(field.options ?? []).map(String)])].map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      ) : type === 'list' ? (
        <textarea {...common} className="ui-input" rows={Math.min(8, Math.max(3, raw.split('\n').length))} placeholder={placeholder || t('configs.listHint')} spellCheck={false} value={raw} onChange={(event) => change(event.target.value)} />
      ) : (
        <Input {...common} type={type === 'secret' ? 'password' : 'text'} inputMode={type === 'integer' ? 'numeric' : type === 'number' ? 'decimal' : undefined} placeholder={type === 'secret' ? '' : placeholder} spellCheck={false} autoComplete="off" value={raw} onChange={(event) => change(event.target.value)} />
      )}
      {help && <small id={`${id}-help`}>{help}</small>}
      {problem && <small id={`${id}-problem`} role="alert" className="text-danger-text">{problem}</small>}
    </div>
  )
}

/** The fields the author has described. Every change goes into the text of the file, and nothing else in it moves. */
export function ConfigForm({ format, fields, text, onChange }: { format: ConfigFormat; fields: readonly ConfigField[]; text: string; onChange(text: string): void }) {
  const values = readValues(format, text, fields.map(({ key }) => key))
  if (!values) return <p className="workspace-state">{t('configs.formBroken')}</p>
  return (
    <div className="workspace-panel config-form">
      {fields.map((field) => (
        <Field key={field.key} field={field} value={values.get(field.key)} onValue={(value) => {
          const next = setValue(format, text, field, value)
          if (next !== null) onChange(next)
          return next !== null
        }} />
      ))}
    </div>
  )
}
