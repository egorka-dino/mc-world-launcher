import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, ChevronRight, FileCog, History, LoaderCircle, Redo2, RotateCw, Search, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import type { ConfigDocument, ConfigEntry, ConfigTarget } from '@shared/configs'
import { checkConfig } from '@shared/configText'
import type { PublicError } from '@shared/errors'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import { invoke } from '../bridge'
import CodeEditor from '../components/config/CodeEditor'
import type { CodeEditorHandle } from '../components/config/CodeEditor'
import { ConfigForm } from '../components/config/ConfigForm'
import { ErrorLine } from '../components/ErrorLine'
import { StatusIcon } from '../components/Status'
import { Button, IconButton } from '../components/ui/Button'
import { Overlay } from '../components/ui/Overlay'
import { errorCopy, t } from '../i18n/t'

/** What is typed and not saved outlives a look at another page; only in memory. */
const drafts = new Map<string, { text: string; revision: string }>()

function Editor({ bridge, target, path, title, saved, banner, onBack }: {
  bridge: LauncherBridge['configs']
  target: ConfigTarget
  path: string
  title: string
  saved: string
  banner: ReactNode
  onBack(): void
}) {
  const draftKey = JSON.stringify([target, path])
  const [file, setFile] = useState<ConfigDocument>()
  const [text, setText] = useState('')
  const [view, setView] = useState<'form' | 'file'>('file')
  const [error, setError] = useState<PublicError>()
  const [busy, setBusy] = useState(false)
  /** Said beside the buttons: a toast would lie over them. */
  const [notice, setNotice] = useState<string>()
  const [leaving, setLeaving] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const code = useRef<CodeEditorHandle>(null)
  const dirty = file !== undefined && text !== file.text

  function accept(next: ConfigDocument, words = next.text) {
    setFile(next)
    setText(words)
  }
  useEffect(() => {
    let active = true
    void invoke(() => bridge.read(target, path)).then((result) => {
      if (!active) return
      if (!result.ok) return setError(result.error)
      const draft = drafts.get(draftKey)
      // The words typed before are about an older file: the save will say so.
      setFile(draft ? { ...result.value, revision: draft.revision } : result.value)
      setText(draft?.text ?? result.value.text)
      setView(result.value.fields.length ? 'form' : 'file')
      setError(undefined)
    })
    return () => { active = false }
    // The place is fixed for this component (see its key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt])

  function edit(next: string) {
    // The editor also reports the text it was given.
    if (next === text) return
    setText(next)
    setError(undefined)
    setNotice(undefined)
    if (!file) return
    if (next === file.text) drafts.delete(draftKey)
    else drafts.set(draftKey, { text: next, revision: file.revision })
  }

  async function run(work: () => Promise<IpcResult<ConfigDocument>>, done?: string): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    const result = await invoke(work)
    setBusy(false)
    if (!result.ok) {
      setError(result.error)
      setLeaving(false)
      return false
    }
    drafts.delete(draftKey)
    accept(result.value)
    setNotice(done)
    return true
  }
  const save = (force = false) => (file ? run(() => bridge.save(target, path, file.revision, text, force), saved) : Promise.resolve(false))

  const format = file?.format
  const checked = useDeferredValue(text)
  const problem = useMemo(() => (format ? checkConfig(format, checked) : null), [format, checked])
  const secrets = useMemo(() => file?.fields.filter(({ type }) => type === 'secret').map(({ key }) => key) ?? [], [file?.fields])
  function showLine(line: number) {
    setView('file')
    requestAnimationFrame(() => code.current?.show(line))
  }
  const broken = error?.code === 'CONFIG_BROKEN' ? Number(error.params?.['line'] ?? 1) : null
  return (
    <section className="workspace-page config-page" aria-labelledby="config-title">
      <header className="catalog-toolbar">
        <IconButton label={t('addons.back')} autoFocus onClick={() => (dirty ? setLeaving(true) : onBack())}><ArrowLeft size={18} aria-hidden /></IconButton>
        <div className="min-w-0 flex-1">
          <h1 id="config-title" className="truncate">{file?.title ?? title}</h1>
          <p className="truncate font-mono text-[12px] text-text-soft" title={path}>{path}</p>
        </div>
        {file && file.fields.length > 0 && (
          <div className="catalog-views">
            <Button aria-pressed={view === 'form'} onClick={() => setView('form')}>{t('configs.form')}</Button>
            <Button aria-pressed={view === 'file'} onClick={() => setView('file')}>{t('configs.file')}</Button>
          </div>
        )}
      </header>
      {banner}
      {!file ? (
        error ? (
          <div className="workspace-state" role="alert">
            <p>{errorCopy(error).title}. {errorCopy(error).hint}</p>
            <IconButton label={t('action.retry')} onClick={() => { setError(undefined); setAttempt(attempt + 1) }}><RotateCw size={17} aria-hidden /></IconButton>
          </div>
        ) : <div className="workspace-state" role="status"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('configs.loading')} /></div>
      ) : (
        <>
          {view === 'form' ? (
            <ConfigForm key={file.revision} format={file.format} fields={file.fields} text={text} onChange={edit} />
          ) : (
            <CodeEditor ref={code} label={path} format={file.format} value={text} secretKeys={secrets} problem={problem} onChange={edit} onSave={() => void save()} />
          )}
          {error && (
            <div className="addon-restart config-trouble" role="alert">
              <span><strong>{errorCopy(error).title}.</strong> {errorCopy(error).hint}</span>
              {broken !== null && (
                <span className="flex gap-2">
                  <Button onClick={() => showLine(broken)}>{t('configs.showLine')}</Button>
                  <Button variant="danger" disabled={busy} onClick={() => void save(true)}>{t('configs.saveAnyway')}</Button>
                </span>
              )}
              {error.code === 'CONFIG_CHANGED' && <Button disabled={busy} onClick={() => void run(() => bridge.read(target, path))}>{t('configs.openNew')}</Button>}
            </div>
          )}
          <footer className="config-actions">
            {view === 'file' && (
              <>
                <IconButton tooltip="top" wrapperClassName="config-left" label={t('configs.undo')} onClick={() => code.current?.undo()}><Undo2 size={17} aria-hidden /></IconButton>
                <IconButton tooltip="top" wrapperClassName="config-left" label={t('configs.redo')} onClick={() => code.current?.redo()}><Redo2 size={17} aria-hidden /></IconButton>
                <IconButton tooltip="top" wrapperClassName="config-left" label={t('configs.search')} onClick={() => code.current?.search()}><Search size={17} aria-hidden /></IconButton>
              </>
            )}
            {problem && !error && <button type="button" className="config-problem" onClick={() => showLine(problem.line)}>{t('configs.mistake', { line: problem.line })}</button>}
            <span className="config-notice" role="status">{notice}</span>
            {file.previous && (
              <IconButton tooltip="top" label={t('configs.restore')} disabled={busy || dirty} onClick={() => void run(() => bridge.restore(target, path, file.revision), t('configs.restored'))}><History size={17} aria-hidden /></IconButton>
            )}
            <Button variant="primary" disabled={busy || !dirty} onClick={() => void save()}>{t('configs.save')}</Button>
          </footer>
        </>
      )}
      {leaving && (
        <Overlay aria-labelledby="config-leave" className="w-[min(420px,92vw)]" onDismiss={() => setLeaving(false)}>
          <div className="space-y-4 p-5">
            <h2 id="config-leave" className="text-lg font-semibold">{t('configs.leave')}</h2>
            <div className="flex flex-wrap justify-end gap-2">
              <Button onClick={() => { drafts.delete(draftKey); onBack() }}>{t('configs.leaveLose')}</Button>
              <Button variant="primary" disabled={busy} onClick={() => void save().then((done) => { if (done) { toast.success(saved); onBack() } })}>{t('configs.save')}</Button>
            </div>
          </div>
        </Overlay>
      )}
    </section>
  )
}

/** The settings files of one mod or plugin, or those that nobody knows the owner of (`owner` null). */
export default function ConfigsScreen({ bridge, target, owner, empty, saved, banner, onOthers, onBack }: {
  bridge: LauncherBridge['configs']
  target: ConfigTarget
  owner: { key: string; title: string } | null
  /** Why there may be nothing yet. */
  empty: string
  /** What is said after a save. */
  saved: string
  banner?: ReactNode
  onOthers(): void
  onBack(): void
}) {
  const [entries, setEntries] = useState<ConfigEntry[]>()
  const [error, setError] = useState<PublicError>()
  const [attempt, setAttempt] = useState(0)
  const [opened, setOpened] = useState<string>()
  const { key } = owner ?? { key: null }
  useEffect(() => {
    let active = true
    void invoke(() => bridge.list(target)).then((result) => {
      if (!active) return
      if (result.ok) setEntries(result.value)
      else setError(result.error)
    })
    return () => { active = false }
    // The target is fixed for this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt])

  const files = entries?.filter((entry) => entry.owner === key && entry.exists)
  const others = entries?.some((entry) => entry.owner === null && entry.exists)
  const single = files?.length === 1 ? files[0]!.path : undefined
  const path = opened ?? single, title = owner?.title ?? t('configs.others')
  if (path) {
    return <Editor key={path} bridge={bridge} target={target} path={path} title={title} saved={saved} banner={banner} onBack={() => (single ? onBack() : setOpened(undefined))} />
  }
  return (
    <section className="workspace-page catalog" aria-labelledby="configs-title">
      <header className="catalog-toolbar">
        <IconButton label={t('addons.back')} autoFocus onClick={onBack}><ArrowLeft size={18} aria-hidden /></IconButton>
        <h1 id="configs-title" className="min-w-0 flex-1 truncate">{title}</h1>
      </header>
      {banner}
      {error ? (
        <div className="flex items-center gap-2">
          <ErrorLine error={error} />
          <IconButton label={t('action.retry')} onClick={() => { setError(undefined); setAttempt(attempt + 1) }}><RotateCw size={17} aria-hidden /></IconButton>
        </div>
      ) : !files ? (
        <div className="workspace-state" role="status"><StatusIcon icon={LoaderCircle} spin tone="busy" label={t('configs.loading')} /></div>
      ) : files.length === 0 ? (
        <div className="workspace-state">
          <FileCog size={26} aria-hidden />
          <p>{owner ? empty : t('configs.noOthers')}</p>
          {owner && others && <Button onClick={onOthers}>{t('configs.others')}</Button>}
        </div>
      ) : (
        <ul className="workspace-panel catalog-list" aria-label={title}>
          {files.map((entry) => {
            const [, ...rest] = entry.path.split('/'), name = rest.pop()!
            return (
              <li key={entry.path}>
                <button type="button" className="workspace-option" onClick={() => setOpened(entry.path)}>
                  <FileCog size={18} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate">{entry.title ?? name}</strong>
                    {(rest.length > 0 || entry.title) && <small className="block truncate">{[...rest, ...(entry.title ? [name] : [])].join(' / ')}</small>}
                  </span>
                  <ChevronRight size={17} aria-hidden />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
