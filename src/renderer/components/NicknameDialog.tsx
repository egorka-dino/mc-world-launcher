import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import type { PublicError } from '@shared/errors'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type { SessionSummary } from '@shared/session'
import { usernameSchema } from '@shared/settings'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { Button, IconButton } from './ui/Button'
import { Input } from './ui/Input'
import { Overlay } from './ui/Overlay'

export function NicknameDialog({
  initialName,
  play,
  serverId,
  bridge,
  saveNickname,
  onDismiss,
  onPlayFailure,
}: {
  initialName: string
  play: boolean
  /** With `play`: join this MC-World server instead of the plain Play. */
  serverId?: string | undefined
  bridge: LauncherBridge
  saveNickname(name: string): Promise<IpcResult<SessionSummary>>
  onDismiss(): void
  onPlayFailure(error: PublicError): void
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const [draft, setDraft] = useState(initialName)
  const [touched, setTouched] = useState(
    Boolean(initialName) && !usernameSchema.safeParse(initialName).success,
  )
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<PublicError>()
  const valid = usernameSchema.safeParse(draft).success
  const invalid = (touched && !valid) || error?.code === 'NICKNAME_INVALID'

  useEffect(() => {
    input.current?.focus()
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    setTouched(true)
    if (!valid) return
    submitting.current = true
    setPending(true)
    setError(undefined)
    try {
      const result = await invoke(() => saveNickname(draft))
      if (!result.ok) {
        setError(result.error)
        return
      }
      onDismiss()
      if (play) {
        void invoke(() => (serverId ? bridge.game.playServer(serverId) : bridge.game.primary())).then((started) => {
          if (!started.ok) onPlayFailure(started.error)
        })
      } else {
        toast.success(t('toast.saved'))
      }
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  function dismiss() {
    if (!submitting.current) onDismiss()
  }

  const issue = error && error.code !== 'NICKNAME_INVALID' ? errorCopy(error) : undefined
  return (
    <Overlay
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-intro`}
      className="w-[520px]"
      onDismiss={dismiss}
    >
      <form
        aria-busy={pending}
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <div className="flex items-center justify-between gap-3 pt-2 pr-3 pb-2 pl-5">
          <h2 id={`${id}-title`} className="text-xl leading-[1.3] font-semibold">
            {t('nick.title')}
          </h2>
          <IconButton label={t('common.close')} onClick={dismiss} disabled={pending}>
            <X size={20} aria-hidden />
          </IconButton>
        </div>
        <div className="space-y-4 px-5 pb-5">
          <p id={`${id}-intro`} className="text-[15px] text-text-soft">
            {t('nick.intro')}
          </p>
          <div className="flex flex-col gap-1">
            <label htmlFor={id} className="text-sm leading-[1.3] font-medium">
              {t('profile.label')}
            </label>
            <Input
              ref={input}
              id={id}
              value={draft}
              aria-invalid={invalid}
              aria-describedby={`${id}-hint`}
              spellCheck={false}
              autoComplete="off"
              placeholder={t('profile.placeholder')}
              readOnly={pending}
              onChange={(event) => {
                setTouched(true)
                setError(undefined)
                setDraft(event.currentTarget.value)
              }}
            />
            <p
              id={`${id}-hint`}
              aria-live="polite"
              className={`text-[13px] ${invalid ? 'text-danger-text' : 'text-text-soft'}`}
            >
              {t('profile.error')}
            </p>
          </div>
          {issue && (
            <p role="alert" className="text-sm text-danger-text">
              <strong>{issue.title}.</strong> {issue.hint}
            </p>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">
          <Button onClick={dismiss} disabled={pending}>
            {t('nick.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={!valid || pending}>
            {t(play ? 'nick.savePlay' : 'nick.save')}
          </Button>
        </div>
      </form>
    </Overlay>
  )
}
