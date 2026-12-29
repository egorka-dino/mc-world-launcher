import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, FolderOpen, FolderSymlink, Image, Maximize, Minimize, Send, Trash2, X } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { IpcResult, LauncherBridge } from '@shared/ipc'
import type { Screenshot, ScreenshotSize, TelegramShareResult } from '@shared/screenshots'
import { toast } from 'sonner'
import { invoke } from '../bridge'
import { Button, IconButton } from '../components/ui/Button'
import { Overlay } from '../components/ui/Overlay'
import { useScreenshotFullscreen } from '../hooks/useScreenshotFullscreen'
import { errorCopy, t } from '../i18n/t'

type Gallery = LauncherBridge['screenshots']
const dayFormat = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric' })
const timeFormat = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' })
const dayLabel = (time: number) => dayFormat.format(time).replace(/\s*г\.$/, '')
const dateLabel = (time: number) => dayLabel(time) + ' · ' + timeFormat.format(time)

type ObserveThumbnail = (node: HTMLElement, callback: (visible: boolean) => void) => () => void

function thumbnailObserver(): ObserveThumbnail {
  const callbacks = new WeakMap<Element, (visible: boolean) => void>()
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) callbacks.get(entry.target)?.(entry.isIntersecting)
  }, { rootMargin: '180px 0px' })
  return (node, callback) => {
    callbacks.set(node, callback)
    observer.observe(node)
    return () => {
      observer.unobserve(node)
      callbacks.delete(node)
    }
  }
}

function useImage(gallery: Gallery, id: string, size: ScreenshotSize) {
  const [image, setImage] = useState<IpcResult<string>>()
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      const result = await invoke(() => gallery.image(id, size))
      if (!active) return
      if (!result.ok && result.error.code === 'CANCELLED') timer = setTimeout(() => void load(), 350)
      else setImage(result)
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [gallery, id, size])
  return image
}

function ThumbnailImage({ gallery, id }: { gallery: Gallery; id: string }) {
  const result = useImage(gallery, id, 'thumbnail')
  if (!result) return null
  if (!result.ok) return <Image aria-hidden />
  return <img alt="" src={result.value} draggable={false} />
}

function Thumbnail({ item, gallery, observe, open }: {
  item: Screenshot
  gallery: Gallery
  observe: ObserveThumbnail | undefined
  open(): void
}) {
  const [visible, setVisible] = useState(!observe)
  const ref = useCallback((node: HTMLButtonElement | null) => {
    if (node) return observe?.(node, setVisible)
  }, [observe])
  return (
    <button
      ref={ref}
      className="screenshot-thumbnail"
      type="button"
      aria-label={t('screenshots.open', { date: dateLabel(item.takenAt) })}
      onClick={open}
    >
      {visible && <ThumbnailImage gallery={gallery} id={item.id} />}
    </button>
  )
}

function FullImage({ gallery, id, date, toggleFullscreen }: {
  gallery: Gallery
  id: string
  date: string
  toggleFullscreen(): void
}) {
  const result = useImage(gallery, id, 'full')
  if (!result) return <p role="status">{t('screenshots.loadingImage')}</p>
  if (!result.ok) return <p role="alert">{errorCopy(result.error).title}</p>
  return <img src={result.value} alt={t('screenshots.image', { date })} draggable={false} onDoubleClick={toggleFullscreen} />
}

interface Selection {
  items: Screenshot[]
  index: number
}

function ScreenshotViewer({ gallery, selection, select, onDismiss, onTrashed }: {
  gallery: Gallery
  selection: Selection
  select(index: number): void
  onDismiss(): void
  onTrashed(id: string): void
}) {
  const { items, index } = selection
  const item = items[index]!
  const date = dateLabel(item.takenAt)
  const close = useRef<HTMLButtonElement>(null)
  const { surface, trigger, controls, isActive, toggle, revealControls } = useScreenshotFullscreen()
  const cancel = useRef<HTMLButtonElement>(null)
  const busy = useRef(false)
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>()
  useEffect(() => () => clearTimeout(noticeTimer.current), [])

  function showNotice(text: string, error = false, persistent = false) {
    clearTimeout(noticeTimer.current)
    setNotice({ text, error })
    if (!error && !persistent) noticeTimer.current = setTimeout(() => setNotice(undefined), 2500)
  }

  function move(delta: number) {
    revealControls()
    const next = index + delta
    if (busy.current || confirm || next < 0 || next >= items.length) return
    setNotice(undefined)
    select(next)
  }

  function toggleFullscreen() {
    if (confirm) return
    void toggle().catch(() => showNotice(t('screenshots.fullscreenFailed'), true))
  }

  function dismiss() {
    if (isActive()) toggleFullscreen()
    else onDismiss()
  }

  async function act(action: 'copy' | 'shareTelegram' | 'reveal' | 'trash') {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setNotice(undefined)
    const result = await invoke<void | TelegramShareResult>(() => gallery[action](item.id))
    busy.current = false
    setPending(false)
    if (action === 'trash') setConfirm(false)
    if (!result.ok) {
      const message = action === 'trash' && result.error.code === 'UNKNOWN'
        ? t('screenshots.trashFailed')
        : errorCopy(result.error).title
      showNotice(message, true)
      return
    }
    if (action === 'copy') showNotice(t('screenshots.copied'))
    if (action === 'shareTelegram' && result.value === 'copied') showNotice(t('screenshots.telegramCopied'), false, true)
    if (action === 'shareTelegram' && result.value === 'unavailable') showNotice(t('screenshots.telegramUnavailable'), true)
    if (action === 'trash') {
      if (items.length > 1) showNotice(t('screenshots.trashed'))
      else toast.success(t('screenshots.trashed'))
      onTrashed(item.id)
    }
  }

  return (
    <>
      <Overlay
        className="screenshots-viewer"
        aria-label={t('screenshots.viewer')}
        onDismiss={dismiss}
        initialFocus={close}
        onKeyDown={event => {
          if (event.key === 'Escape' && event.repeat) {
            event.preventDefault()
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            move(event.key === 'ArrowLeft' ? -1 : 1)
          } else if (
            !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey &&
            (event.code === 'KeyF' || event.key.toLowerCase() === 'f' ||
              (event.key === 'Escape' && isActive()))
          ) {
            event.preventDefault()
            toggleFullscreen()
          }
        }}
      >
        <div className="screenshots-viewer-header">
          <time dateTime={new Date(item.takenAt).toISOString()}>{date}</time>
          <div className="screenshots-viewer-actions">
            <IconButton ref={trigger} label={t('screenshots.fullscreen')} shortcut="F" onClick={toggleFullscreen}><Maximize size={18} aria-hidden /></IconButton>
            <IconButton ref={close} label={t('screenshots.close')} shortcut="Esc" onClick={dismiss}><X size={18} aria-hidden /></IconButton>
          </div>
        </div>
        <div
          ref={surface}
          className="screenshots-viewer-image"
          tabIndex={-1}
          data-controls={controls ? '' : undefined}
          onPointerMove={revealControls}
          onFocus={revealControls}
        >
          <FullImage key={item.id} gallery={gallery} id={item.id} date={date} toggleFullscreen={toggleFullscreen} />
          <div className="screenshots-full-controls">
            <IconButton className="screenshots-full-exit" label={t('screenshots.exitFullscreen')} shortcut="Esc" onClick={toggleFullscreen}>
              <Minimize size={20} aria-hidden />
            </IconButton>
            <IconButton className="screenshots-full-previous" label={t('screenshots.previous')} shortcut="←" aria-disabled={index === 0 || pending} onClick={() => move(-1)}>
              <ChevronLeft size={22} aria-hidden />
            </IconButton>
            <IconButton className="screenshots-full-next" label={t('screenshots.next')} shortcut="→" aria-disabled={index === items.length - 1 || pending} onClick={() => move(1)}>
              <ChevronRight size={22} aria-hidden />
            </IconButton>
          </div>
        </div>
        <div className="screenshots-viewer-footer">
          <div className="screenshots-viewer-nav">
            <IconButton label={t('screenshots.previous')} shortcut="←" tooltip="top" aria-disabled={index === 0 || pending} onClick={() => move(-1)}>
              <ChevronLeft size={18} aria-hidden />
            </IconButton>
            <span className="screenshots-position" aria-live="polite">{index + 1} / {items.length}</span>
            <IconButton label={t('screenshots.next')} shortcut="→" tooltip="top" aria-disabled={index === items.length - 1 || pending} onClick={() => move(1)}>
              <ChevronRight size={18} aria-hidden />
            </IconButton>
          </div>
          <div className="screenshots-viewer-actions">
            <IconButton label={t('screenshots.shareTelegram')} tooltip="top" aria-disabled={pending} onClick={() => void act('shareTelegram')}><Send size={18} aria-hidden /></IconButton>
            <IconButton label={t('screenshots.copy')} tooltip="top" aria-disabled={pending} onClick={() => void act('copy')}><Copy size={18} aria-hidden /></IconButton>
            <IconButton label={t('screenshots.reveal')} tooltip="top" aria-disabled={pending} onClick={() => void act('reveal')}><FolderSymlink size={18} aria-hidden /></IconButton>
            <IconButton className="screenshots-trash" label={t('screenshots.trash')} tooltip="top" aria-disabled={pending} onClick={() => { if (!busy.current) setConfirm(true) }}>
              <Trash2 size={18} aria-hidden />
            </IconButton>
          </div>
        </div>
        {notice && <p className="screenshots-notice" role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      </Overlay>
      {confirm && (
        <Overlay
          className="screenshots-confirm"
          aria-labelledby="screenshots-confirm-title"
          onDismiss={() => { if (!busy.current) setConfirm(false) }}
          initialFocus={cancel}
        >
          <h2 id="screenshots-confirm-title">{t('screenshots.confirm')}</h2>
          <p>{date}</p>
          <div className="screenshots-viewer-actions">
            <Button ref={cancel} disabled={pending} onClick={() => setConfirm(false)}>{t('screenshots.cancel')}</Button>
            <Button variant="danger" disabled={pending} onClick={() => void act('trash')}>{t('screenshots.confirmAction')}</Button>
          </div>
        </Overlay>
      )}
    </>
  )
}

export function ScreenshotsScreen({ gallery }: { gallery: Gallery }) {
  const [items, setItems] = useState<Screenshot[]>()
  const [error, setError] = useState<PublicError>()
  const [revision, setRevision] = useState(0)
  const [selection, setSelection] = useState<Selection>()
  const [observe] = useState(() => typeof IntersectionObserver === 'undefined' ? undefined : thumbnailObserver())
  const folder = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const openingFolder = useRef(false)

  useEffect(() => {
    let active = true
    let pending = false
    const refresh = async () => {
      if (pending || document.hidden) return
      pending = true
      const result = await invoke(gallery.list)
      pending = false
      if (!active) return
      if (result.ok) {
        setError(undefined)
        setItems(previous => (
          previous?.length === result.value.length && previous.every((item, i) => item.id === result.value[i]?.id)
            ? previous
            : result.value
        ))
      } else if (result.error.code !== 'CANCELLED') {
        setError(result.error)
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 2500)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [gallery, revision])

  async function openFolder() {
    if (openingFolder.current) return
    openingFolder.current = true
    const result = await invoke(gallery.openFolder)
    openingFolder.current = false
    if (!result.ok) toast.error(errorCopy(result.error).title)
    setRevision(value => value + 1)
  }

  function dismiss() {
    setSelection(undefined)
    requestAnimationFrame(() => { if (!opener.current?.isConnected) folder.current?.focus() })
  }

  function trashed(id: string) {
    setItems(current => current?.filter(item => item.id !== id))
    setRevision(value => value + 1)
    if (!selection) return
    const remaining = selection.items.filter(item => item.id !== id)
    if (remaining.length === 0) dismiss()
    else setSelection({ items: remaining, index: Math.min(selection.index, remaining.length - 1) })
  }

  const groups = new Map<string, { item: Screenshot; index: number }[]>()
  items?.forEach((item, index) => {
    const label = dayLabel(item.takenAt)
    const group = groups.get(label)
    if (group) group.push({ item, index })
    else groups.set(label, [{ item, index }])
  })

  return (
    <div className="screenshots-page">
      <header className="screenshots-toolbar">
        <h1>{t('nav.screenshots')}</h1>
        <IconButton ref={folder} variant="default" label={t('screenshots.openFolder')} onClick={() => void openFolder()}>
          <FolderOpen size={18} aria-hidden />
        </IconButton>
      </header>
      <div className="screenshots-groups">
        {error ? (
          <div className="workspace-state" role="alert">
            {errorCopy(error).title}
            <Button onClick={() => setRevision(value => value + 1)}>{t('screenshots.retry')}</Button>
          </div>
        ) : !items ? (
          <p className="workspace-state" role="status">{t('screenshots.loading')}</p>
        ) : items.length === 0 ? (
          <p className="workspace-state" role="status"><Image size={24} aria-hidden />{t('screenshots.empty')}</p>
        ) : Array.from(groups, ([day, group]) => (
          <section className="screenshots-day" key={day}>
            <h2>{day}</h2>
            <div className="screenshots-grid">
              {group.map(({ item, index }) => (
                <Thumbnail key={item.id} item={item} gallery={gallery} observe={observe} open={() => {
                  opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
                  setSelection({ items, index })
                }} />
              ))}
            </div>
          </section>
        ))}
      </div>
      {selection && (
        <ScreenshotViewer
          gallery={gallery}
          selection={selection}
          select={index => setSelection({ ...selection, index })}
          onDismiss={dismiss}
          onTrashed={trashed}
        />
      )}
    </div>
  )
}
