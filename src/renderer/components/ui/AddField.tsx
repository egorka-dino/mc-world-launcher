import { useId, useRef, useState } from 'react'
import { LoaderCircle, Plus } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { IpcResult } from '@shared/ipc'
import { invoke } from '../../bridge'
import { ErrorLine } from '../ErrorLine'
import { Button } from './Button'
import { Input } from './Input'

/** One field with «+» inside. The text stays when it could not be added. */
export function AddField({ label, placeholder, addLabel, onAdd }: {
  label: string
  placeholder: string
  addLabel: string
  onAdd(text: string): Promise<IpcResult<unknown>>
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<PublicError>()

  async function add() {
    if (!text.trim() || pending) return
    setPending(true)
    setError(undefined)
    const result = await invoke(() => onAdd(text))
    setPending(false)
    if (result.ok) setText('')
    else setError(result.error)
    input.current?.focus()
  }

  return (
    <form className="add-field" onSubmit={(event) => { event.preventDefault(); void add() }}>
      <div className="relative">
        <Input
          ref={input}
          aria-label={label}
          title={label}
          placeholder={placeholder}
          className="pr-10 font-mono"
          value={text}
          maxLength={300}
          spellCheck={false}
          autoComplete="off"
          readOnly={pending}
          aria-invalid={error !== undefined}
          aria-describedby={error ? id : undefined}
          onChange={(event) => { setText(event.currentTarget.value); setError(undefined) }}
        />
        <Button type="submit" className="add-field-button" title={addLabel} aria-label={addLabel} disabled={pending || !text.trim()}>
          {pending ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <Plus size={16} strokeWidth={1.8} aria-hidden />}
        </Button>
      </div>
      <div id={id}><ErrorLine error={error} /></div>
    </form>
  )
}
