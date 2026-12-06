import { useId, useRef, useState } from 'react'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import { BUSY_KINDS } from '@shared/lifecycle'
import type { GameState } from '@shared/lifecycle'
import { SEED_WORLD_VERSION } from '@shared/seedWorld'
import type { SeedWorldLink } from '@shared/seedWorld'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { InstallProgress, installAnnouncement } from './InstallProgress'
import { Button } from './ui/Button'
import { Overlay } from './ui/Overlay'

export function SeedWorldDialog({ link, bridge, game, waking, onDismiss }: {
  link: SeedWorldLink
  bridge: LauncherBridge
  game: GameState | undefined
  waking: boolean
  onDismiss(): void
}) {
  const id = useId()
  const close = useRef<HTMLButtonElement>(null)
  const submitting = useRef(false)
  const [pending, setPending] = useState(false)
  const [requested, setRequested] = useState(false)
  const [error, setError] = useState<PublicError>()
  const world = link.world
  const supported = world?.version === SEED_WORLD_VERSION
  const busy = waking || !!game && (BUSY_KINDS.includes(game.kind) || (game.kind === 'checking' && game.thenPlay))
  const status = requested ? game : undefined
  const working = pending || (status?.kind === 'checking' && status.thenPlay) || status?.kind === 'launching' || status?.kind === 'installing'
  const issue = error ?? (status?.kind === 'error' ? status.error : undefined)
  const copy = issue && errorCopy(issue)

  async function play() {
    if (!world || submitting.current) return
    submitting.current = true
    setPending(true)
    setError(undefined)
    const result = await invoke(() => bridge.world.play(world))
    if (result.ok) setRequested(true)
    else setError(result.error)
    setPending(false)
    submitting.current = false
  }

  return (
    <Overlay aria-labelledby={id} initialFocus={close} className="w-[460px]" onDismiss={() => { if (!working) onDismiss() }}>
      <div className="space-y-4 p-5">
        <h2 id={id} className="text-xl font-semibold">{t('world.title')}</h2>
        {world ? (
          <>
            <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="text-text-soft">{t('world.seed')}</dt>
              <dd className="font-mono break-all">{world.seed}</dd>
              <dt className="text-text-soft">{t('world.version')}</dt>
              <dd>{world.version}</dd>
            </dl>
            {supported && <p className="text-sm text-text-soft">{t('world.location')} {t('world.offline')}</p>}
            {!supported && <p role="alert" className="text-sm">{t('world.unsupported', { version: SEED_WORLD_VERSION })}</p>}
          </>
        ) : <p role="alert" className="text-sm">{t('world.invalid')}</p>}
        {copy && <p role="alert" className="text-sm text-danger-text"><strong>{copy.title}.</strong> {copy.hint}</p>}
        {status?.kind === 'installing' && <InstallProgress progress={status} />}
        <div role="status" className="text-sm text-text-soft empty:hidden">
          {supported && busy && !requested && t('world.busy')}
          {status?.kind === 'installing' && <span className="sr-only">{installAnnouncement(status)}</span>}
          {status?.kind === 'checking' && status.thenPlay && t('version.checking')}
          {status?.kind === 'launching' && t('state.launching')}
          {status?.kind === 'running' && t('state.running')}
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">
        {status?.kind === 'installing' ? (
          <Button onClick={() => { void invoke(bridge.game.cancel) }}>{t('action.cancel')}</Button>
        ) : <Button ref={close} onClick={onDismiss} disabled={working}>{t('common.close')}</Button>}
        {supported && status?.kind !== 'running' && (
          <Button variant="primary" onClick={() => void play()} disabled={!game || busy || working}>{t(copy ? 'action.retry' : 'world.play')}</Button>
        )}
      </div>
    </Overlay>
  )
}
