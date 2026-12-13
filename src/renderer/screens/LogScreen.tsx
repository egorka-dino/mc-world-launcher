import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { ArrowDown, ClipboardCopy, Copy, Download, Folder, LoaderCircle, Pin, X } from 'lucide-react'
import { toast } from 'sonner'
import type { PublicError } from '@shared/errors'
import { MAX_LOG_LINES } from '@shared/ipc'
import type { LauncherBridge } from '@shared/ipc'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { copyDiagnostics } from '../components/ErrorBanner'
import { StatusIcon } from '../components/Status'
import { Button, IconButton } from '../components/ui/Button'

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

const levels = ['info', 'warn', 'error'] as const
const logTones = { info: 'text-text', warn: 'text-accent-2', error: 'text-danger-text' } as const
type Level = (typeof levels)[number]

function logLevel(line: string): Level {
  const launcherLevel = /^\{"t":"[^"]+","level":"(info|warn|error)"/.exec(line)?.[1]
  if (launcherLevel === 'warn' || launcherLevel === 'error' || launcherLevel === 'info') return launcherLevel
  if (/^\[(?:stderr|(?:[^\]]*\/)?(?:ERROR|FATAL))\]/i.test(line)) return 'error'
  if (/^\[(?:[^\]]*\/)?WARN\]/.test(line)) return 'warn'
  return 'info'
}

function downloadLog(lines: string[], source: LogSource) {
  const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `mc-world-${source}.log`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function LogPanel({
  bridge,
  source,
  id,
  query,
  level,
  controls,
}: {
  bridge: LauncherBridge
  source: LogSource
  id: string
  query: string
  level: Level | 'all'
  controls: ReactNode
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const autoScroll = useRef(true)
  const manuallyPaused = useRef(false)
  const [paused, setPaused] = useState(false)
  const [lines, setLines] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<PublicError>()
  const [revision, retry] = useState(0)
  const [copyFailed, setCopyFailed] = useState(false)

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
  }, [bridge, source, revision])

  const search = query.trim().toLowerCase()
  const visible = lines.filter(
    (line) =>
      (level === 'all' || logLevel(line) === level) && (!search || line.toLowerCase().includes(search)),
  )

  useLayoutEffect(() => {
    if (autoScroll.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [lines, query, level])

  function resume() {
    manuallyPaused.current = false
    autoScroll.current = true
    setPaused(false)
    if (scroll.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight
      scroll.current.focus()
    }
  }

  return (
    <div className="log-panel">
      <div className="log-toolbar">
        {controls}
        <div className="log-actions">
          <IconButton
            label={t('logs.follow')}
            aria-pressed={!paused}
            onClick={() => {
              if (paused) resume()
              else {
                manuallyPaused.current = true
                autoScroll.current = false
                setPaused(true)
              }
            }}
          >
            <Pin size={17} aria-hidden />
          </IconButton>
          <IconButton
            label={t('logs.copy')}
            disabled={visible.length === 0}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(visible.join('\n'))
                setCopyFailed(false)
                toast.success(t('diag.copied'))
              } catch {
                setCopyFailed(true)
              }
            }}
          >
            <Copy size={17} aria-hidden />
          </IconButton>
          <IconButton
            label={t('logs.download')}
            disabled={visible.length === 0}
            onClick={() => downloadLog(visible, source)}
          >
            <Download size={17} aria-hidden />
          </IconButton>
        </div>
      </div>
      {copyFailed && (
        <p role="alert" className="text-danger-text">
          {t('diag.failed')}
        </p>
      )}
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${source}`} className="log-body">
        <div
          ref={scroll}
          tabIndex={0}
          aria-label={t(source === 'game' ? 'logs.game' : 'logs.launcher')}
          className="log-lines"
          onScroll={(event) => {
            const element = event.currentTarget
            const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 8
            autoScroll.current = atBottom && !manuallyPaused.current
            setPaused(!autoScroll.current)
          }}
        >
          {loading && (
            <p role="status" className="font-sans">
              <StatusIcon icon={LoaderCircle} spin tone="busy" size={20} label={t('logs.load')} />
            </p>
          )}
          {error && (
            <div className="font-sans">
              <p role="alert" className="text-danger-text">
                {errorCopy(error).title}. {errorCopy(error).hint}
              </p>
              <Button
                className="mt-2"
                onClick={() => {
                  setError(undefined)
                  setLoading(true)
                  retry(revision + 1)
                }}
              >
                {t('action.retry')}
              </Button>
            </div>
          )}
          {!loading && !error && !lines.length && (
            <p className="font-sans text-text-soft">
              {t(source === 'game' ? 'logs.empty' : 'logs.launcherEmpty')}
            </p>
          )}
          {!loading && !error && lines.length > 0 && !visible.length && (
            <p className="font-sans text-text-soft">{t('logs.noMatches')}</p>
          )}
          {!!visible.length && (
            <pre className="wrap-anywhere whitespace-pre-wrap">
              {visible.map((line, index) => (
                <span key={index} className={logTones[logLevel(line)]}>
                  {line}
                  {'\n'}
                </span>
              ))}
            </pre>
          )}
        </div>
        {paused && (
          <IconButton label={t('logs.toBottom')} tooltip="top" variant="default" wrapperClassName="log-bottom" onClick={resume}>
            <ArrowDown size={17} aria-hidden />
          </IconButton>
        )}
      </div>
    </div>
  )
}

export function LogScreen({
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
  const [query, setQuery] = useState('')
  const [level, setLevel] = useState<Level | 'all'>('all')
  const [issue, setIssue] = useState<PublicError>()
  const [copyFailed, setCopyFailed] = useState(false)

  useEffect(() => {
    document.getElementById(`${id}-${source}`)?.focus()
  }, [id, source])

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
  }

  return (
    <section className="workspace-page log-page" aria-labelledby={`${id}-title`}>
      <div className="flex shrink-0 items-center gap-1">
        <h1 id={`${id}-title`} className="mr-auto">{t('logs.title')}</h1>
        <IconButton
          label={t('diag.copy')}
          onClick={async () => {
            setIssue(undefined)
            const result = await copyDiagnostics(bridge)
            setCopyFailed(result === null)
            if (result && !result.ok) setIssue(result.error)
          }}
        >
          <ClipboardCopy size={18} strokeWidth={1.8} aria-hidden />
        </IconButton>
        <IconButton
          label={t('settings.openLogs')}
          onClick={async () => {
            setIssue(undefined)
            setCopyFailed(false)
            const result = await invoke(bridge.shell.openLogsDir)
            if (!result.ok) setIssue(result.error)
          }}
        >
          <Folder size={18} strokeWidth={1.8} aria-hidden />
        </IconButton>
        <IconButton label={t('common.close')} onClick={onDismiss}>
          <X size={20} aria-hidden />
        </IconButton>
      </div>
      <LogPanel
        key={source}
        bridge={bridge}
        source={source}
        id={id}
        query={query}
        level={level}
        controls={
          <>
            <div role="tablist" aria-label={t('logs.title')} className="flex shrink-0 gap-1">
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
            <select
              aria-label={t('logs.level')}
              className="ui-input log-level"
              value={level}
              onChange={(event) => {
                const next = event.target.value
                if (next === 'all' || next === 'info' || next === 'warn' || next === 'error') setLevel(next)
              }}
            >
              <option value="all">{t('logs.allLevels')}</option>
              {levels.map((item) => (
                <option key={item} value={item}>
                  {item.toUpperCase()}
                </option>
              ))}
            </select>
            <input
              type="search"
              className="ui-input log-query"
              aria-label={t('logs.search')}
              placeholder={t('logs.search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </>
        }
      />
      {(copyFailed || issue) && (
        <footer className="shrink-0">
          {copyFailed && (
            <p role="alert" className="text-sm text-danger-text">
              {t('diag.failed')}
            </p>
          )}
          {issue && (
            <p role="alert" className="text-sm text-danger-text">
              {errorCopy(issue).title}. {errorCopy(issue).hint}
            </p>
          )}
        </footer>
      )}
    </section>
  )
}
