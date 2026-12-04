import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { ArrowDown, X } from 'lucide-react'
import { Toaster } from 'sonner'
import type { PublicError } from '@shared/errors'
import { MAX_LOG_LINES } from '@shared/ipc'
import type { LauncherBridge } from '@shared/ipc'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { copyDiagnostics } from './ErrorBanner'
import { Button, IconButton } from './ui/Button'
import { Overlay } from './ui/Overlay'

export type LogSource = 'game' | 'launcher'
const sources: readonly LogSource[] = ['game', 'launcher']

function appendLines(current: string[], incoming: string[]) {
  return [...current, ...incoming].slice(-MAX_LOG_LINES)
}

/** The history read can include the first live batch, so match its suffix against the buffered prefix once. */
function joinHistory(history: string[], received: string[]) {
  for (let count = Math.min(history.length, received.length); count > 0; count--) {
    if (received.slice(0, count).every((line, index) => line === history[history.length - count + index])) {
      return appendLines(history, received.slice(count))
    }
  }
  return appendLines(history, received)
}

function logTone(line: string) {
  if (/\bstderr\b|\[(?:[^\]]*\/)?(?:ERROR|FATAL)\]/i.test(line)) return 'text-danger-text'
  if (/\bWARN\b/.test(line)) return 'text-accent-2'
  return 'text-text'
}

function LogPanel({ bridge, source, id }: { bridge: LauncherBridge; source: LogSource; id: string }) {
  const scroll = useRef<HTMLDivElement>(null)
  const autoScroll = useRef(true)
  const [paused, setPaused] = useState(false)
  const [lines, setLines] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<PublicError>()

  useEffect(() => {
    let active = true
    let reading = true
    let buffered: string[] = []
    const unsubscribe =
      source === 'game'
        ? bridge.on.gameLog((batch) => {
            if (reading) buffered = appendLines(buffered, batch)
            else setLines((current) => appendLines(current, batch))
          })
        : undefined
    void invoke(() => bridge.diag.recentLog({ lines: MAX_LOG_LINES, source })).then((result) => {
      if (!active) return
      reading = false
      setLoading(false)
      if (result.ok) setLines(joinHistory(result.value, buffered))
      else {
        setError(result.error)
        setLines(buffered)
      }
      buffered = []
    })
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [bridge, source])

  useLayoutEffect(() => {
    if (autoScroll.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [lines])

  function resume() {
    autoScroll.current = true
    setPaused(false)
    if (scroll.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight
      scroll.current.focus()
    }
  }

  return (
    <div
      role="tabpanel"
      id={`${id}-panel`}
      aria-labelledby={`${id}-${source}`}
      className="relative min-h-0 flex-1"
    >
      <div
        ref={scroll}
        tabIndex={0}
        aria-label={t(source === 'game' ? 'logs.game' : 'logs.launcher')}
        className="absolute inset-0 overflow-auto bg-code-bg p-4 font-mono text-[13px] leading-[1.5] font-medium [outline-offset:-3px]"
        onScroll={(event) => {
          const element = event.currentTarget
          const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 8
          autoScroll.current = atBottom
          setPaused(!atBottom)
        }}
      >
        {loading && (
          <p role="status" className="font-sans text-text-soft">
            {t('logs.load')}
          </p>
        )}
        {error && (
          <p role="alert" className="font-sans text-danger-text">
            {errorCopy(error).title}. {errorCopy(error).hint}
          </p>
        )}
        {!loading && !error && !lines.length && (
          <p className="font-sans text-text-soft">
            {t(source === 'game' ? 'logs.empty' : 'logs.launcherEmpty')}
          </p>
        )}
        {!!lines.length && (
          <pre className="wrap-anywhere whitespace-pre-wrap">
            {lines.map((line, index) => (
              <span key={index} className={logTone(line)}>
                {line}
                {'\n'}
              </span>
            ))}
          </pre>
        )}
      </div>
      {paused && (
        <Button className="absolute right-4 bottom-4 rounded-full" onClick={resume}>
          {t('logs.toBottom')} <ArrowDown size={16} aria-hidden />
        </Button>
      )}
    </div>
  )
}

export function LogDrawer({
  bridge,
  initialSource,
  onDismiss,
}: {
  bridge: LauncherBridge
  initialSource: LogSource
  onDismiss(): void
}) {
  const id = useId()
  const [source, setSource] = useState(initialSource)
  const [issue, setIssue] = useState<PublicError>()
  const [copyFailed, setCopyFailed] = useState(false)

  useEffect(() => {
    document.getElementById(`${id}-${initialSource}`)?.focus()
  }, [id, initialSource])

  function switchTab(event: KeyboardEvent<HTMLButtonElement>) {
    const next =
      event.key === 'Home'
        ? 'game'
        : event.key === 'End'
          ? 'launcher'
          : event.key === 'ArrowLeft' || event.key === 'ArrowRight'
            ? source === 'game'
              ? 'launcher'
              : 'game'
            : undefined
    if (!next) return
    event.preventDefault()
    setSource(next)
    document.getElementById(`${id}-${next}`)?.focus()
  }

  return (
    <Overlay
      aria-labelledby={`${id}-title`}
      onDismiss={onDismiss}
      className="w-full min-[900px]:w-[560px]"
      style={{
        inset: '0 0 0 auto',
        margin: 0,
        maxWidth: 'none',
        maxHeight: 'none',
        height: '100%',
        borderRadius: '8px 0 0 8px',
      }}
    >
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center justify-between px-5 py-2">
          <h2 id={`${id}-title`} className="text-xl leading-[1.3] font-semibold">
            {t('logs.title')}
          </h2>
          <IconButton label={t('common.close')} onClick={onDismiss}>
            <X size={20} aria-hidden />
          </IconButton>
        </div>
        <div
          role="tablist"
          aria-label={t('logs.title')}
          className="flex shrink-0 gap-2 border-y border-border px-5 py-2"
        >
          {sources.map((tab) => (
            <Button
              key={tab}
              variant={tab === source ? 'default' : 'ghost'}
              role="tab"
              id={`${id}-${tab}`}
              aria-selected={tab === source}
              aria-controls={`${id}-panel`}
              tabIndex={tab === source ? 0 : -1}
              onKeyDown={switchTab}
              onClick={() => setSource(tab)}
            >
              {t(tab === 'game' ? 'logs.game' : 'logs.launcher')}
            </Button>
          ))}
        </div>
        <LogPanel key={source} bridge={bridge} source={source} id={id} />
        <footer className="shrink-0 border-t border-border px-5 py-3">
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={async () => {
                setIssue(undefined)
                const result = await copyDiagnostics(bridge, id)
                setCopyFailed(result === null)
                if (result && !result.ok) setIssue(result.error)
              }}
            >
              {t('diag.copy')}
            </Button>
            <Button
              onClick={async () => {
                setIssue(undefined)
                setCopyFailed(false)
                const result = await invoke(bridge.shell.openLogsDir)
                if (!result.ok) setIssue(result.error)
              }}
            >
              {t('settings.openLogs')}
            </Button>
          </div>
          {copyFailed && (
            <p role="alert" className="mt-2 text-sm text-danger-text">
              {t('diag.failed')}
            </p>
          )}
          {issue && (
            <p role="alert" className="mt-2 text-sm text-danger-text">
              {errorCopy(issue).title}. {errorCopy(issue).hint}
            </p>
          )}
        </footer>
      </div>
      <Toaster
        id={id}
        containerAriaLabel={t('toast.notifications')}
        theme="dark"
        position="bottom-center"
        duration={4000}
        toastOptions={{
          style: {
            background: 'var(--color-panel-2)',
            color: 'var(--color-text)',
            borderColor: 'var(--color-border)',
          },
        }}
      />
    </Overlay>
  )
}
