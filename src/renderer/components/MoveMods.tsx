import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ArrowRightLeft, LoaderCircle, Package, X } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import type { ModMove, ModMoveOffer, MovingMod } from '@shared/mods'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { StatusIcon } from './Status'
import { Button, IconButton } from './ui/Button'
import { Overlay } from './ui/Overlay'

/** The mods of another version that are not on this one. `moment` changes with everything that may have changed them. */
export function useMoveOffer(bridge: LauncherBridge, version: string, moment: string) {
  const [found, setFound] = useState<{ version: string; offer: ModMoveOffer | null }>()
  // The latest question wins, whichever answer comes last.
  const latest = useRef<symbol>(undefined)
  const look = useCallback(async () => {
    const mine = (latest.current = Symbol()), result = await invoke(() => bridge.mods.moveOffer(version))
    if (mine === latest.current) setFound({ version, offer: result.ok ? result.value : null })
  }, [bridge, version])
  useEffect(() => {
    const again = () => void look()
    again()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [look, moment])
  return { offer: found?.version === version ? found.offer : null, look }
}

/** Above Play: there are mods that can be moved to the selected version. */
export function MoveModsBanner({ offer, version, onOpen, onHide }: { offer: ModMoveOffer; version: string; onOpen(): void; onHide(): void }) {
  return (
    <section role="status" className="mx-[var(--window-gutter)] mb-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-accent-3 bg-panel px-4 py-2 min-[900px]:flex-nowrap">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <ArrowRightLeft size={20} aria-hidden className="mt-0.5 shrink-0 text-accent-3" />
        <p className="line-clamp-2 min-w-0 font-semibold" title={offer.ready.join(', ')}>
          {offer.first ? t('move.offer', { from: offer.from, version }) : t('move.news', { version, names: offer.ready.join(', ') })}
        </p>
      </div>
      <div className="ml-auto flex items-center gap-1.5">
        <Button variant="primary" className="px-3 text-sm" onClick={onOpen}>{t('move.look')}</Button>
        <IconButton label={t('move.hide')} tooltip="top" onClick={onHide}><X size={18} aria-hidden /></IconButton>
      </div>
    </section>
  )
}

function Icon({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="move-icon" aria-hidden>
      {url && !failed ? <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : <Package size={15} />}
    </span>
  )
}

function Group({ title, items }: { title: string; items: { key: string; title: string; icon?: string | null; note?: string | undefined }[] }) {
  const id = useId()
  if (!items.length) return null
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="mb-1 text-sm font-semibold text-text-soft">{title}</h3>
      <ul className="move-list max-h-[36vh] overflow-auto" tabIndex={0} aria-labelledby={id}>
        {items.map((item) => (
          <li key={item.key}>
            <Icon url={item.icon ?? null} />
            <span className="min-w-0 flex-1 wrap-anywhere">{item.title}</span>
            {item.note && <small className="shrink-0 text-[13px] text-text-soft">{item.note}</small>}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** What does not come. Always in sight, however long the list above is. */
function Rest({ title, items }: { title: string; items: { title: string }[] }) {
  if (!items.length) return null
  return <p className="max-h-[4.2em] overflow-auto text-sm wrap-anywhere"><span className="font-semibold text-text-soft">{title}:</span> {items.map((item) => item.title).join(', ')}</p>
}

/** First what a move brings and what has no release yet, then what it has brought. */
export function MoveModsDialog({ bridge, version, from, locked, onMoved, onDismiss }: {
  bridge: LauncherBridge['mods']
  version: string
  from: string
  /** The game is open. */
  locked: boolean
  onMoved(): void
  onDismiss(): void
}) {
  const id = useId(), cancel = useRef<HTMLButtonElement>(null)
  const [source, setSource] = useState(from)
  const [asked, setAsked] = useState(0)
  const [plan, setPlan] = useState<ModMove>()
  const [error, setError] = useState<PublicError>()
  const [status, setStatus] = useState<'asking' | 'ready' | 'moving' | 'stopping' | 'done'>('asking')

  useEffect(() => {
    let active = true
    void invoke(() => bridge.movePlan(version, source)).then((result) => {
      if (!active) return
      if (result.ok) setPlan(result.value)
      else setError(result.error)
      setStatus('ready')
    })
    return () => { active = false }
  }, [bridge, version, source, asked])

  function ask(next = source) {
    setPlan(undefined)
    setError(undefined)
    setStatus('asking')
    setSource(next)
    setAsked((count) => count + 1)
  }

  async function move() {
    setError(undefined)
    setStatus('moving')
    const result = await invoke(() => bridge.move(version, source))
    if (result.ok) {
      setPlan(result.value)
      setStatus('done')
      onMoved()
    } else {
      if (result.error.code !== 'CANCELLED') setError(result.error)
      setStatus('ready')
    }
  }

  const busy = status === 'moving' || status === 'stopping', done = status === 'done'
  const of = (state: MovingMod['state']) => (plan?.items ?? []).filter((item) => item.state === state)
    .map((item) => ({ key: item.id, title: item.title, icon: item.icon, note: item.enabled ? undefined : t('skipped.off') }))
  const extra = [
    ...(plan?.needs ?? []).map((title) => ({ key: `needs ${title}`, title, note: t('move.needed') })),
    ...(plan?.shaders ?? []).map((title) => ({ key: `shader ${title}`, title, note: t('move.shader') })),
  ]
  const coming = [...of(done ? 'moved' : 'ready'), ...extra]
  return (
    <Overlay aria-labelledby={id} initialFocus={cancel} className="w-[460px]" onDismiss={() => { if (!busy) onDismiss() }}>
      <div className="space-y-4 p-5" aria-busy={busy || status === 'asking'}>
        <h2 id={id} className="text-xl font-semibold">{t('move.title', { from: source, version })}</h2>
        {plan && plan.sources.length > 1 && !done && (
          <div className="grid grid-cols-[auto_1fr] items-center gap-3 text-sm">
            <label htmlFor={`${id}-from`}>{t('move.from')}</label>
            <select id={`${id}-from`} className="ui-input" value={source} disabled={busy} onChange={(event) => ask(event.currentTarget.value)}>
              {plan.sources.map((one) => <option key={one} value={one}>{one}</option>)}
            </select>
          </div>
        )}
        {status === 'asking' && <div role="status"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('move.asking')} /></div>}
        {plan && (
          <div className="space-y-3" role={done ? 'status' : undefined}>
            <Group title={t(done ? 'move.moved' : 'move.ready')} items={coming} />
            <Rest title={t('move.clash')} items={of('clash')} />
            <Rest title={t('move.later', { version })} items={of('later')} />
            <Rest title={t('move.unknown')} items={of('unknown')} />
          </div>
        )}
        {error && <p role="alert" className="text-sm font-semibold text-danger-text" title={error.details}>{errorCopy(error).title}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
        {busy && <span className="mr-auto" role="status"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('move.moving')} /></span>}
        <Button ref={cancel} disabled={status === 'stopping'} onClick={() => {
          if (!busy) return onDismiss()
          setStatus('stopping')
          void invoke(bridge.stopMove)
        }}>{t(busy ? 'action.cancel' : done || (plan && !coming.length) ? 'common.close' : 'friends.cancel')}</Button>
        {error && !plan ? <Button variant="primary" onClick={() => ask()}>{t('action.retry')}</Button>
          : !done && (status === 'asking' || of('ready').length > 0) && (
            <Button variant="primary" disabled={locked || status !== 'ready'} onClick={() => void move()}>{t(error ? 'action.retry' : 'move.move')}</Button>
          )}
      </div>
    </Overlay>
  )
}
