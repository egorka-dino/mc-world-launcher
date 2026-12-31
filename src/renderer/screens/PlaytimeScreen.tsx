import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Clock, Info } from 'lucide-react'
import type { LauncherBridge } from '@shared/ipc'
import { clipPlaytime, totalPlaytime } from '@shared/playtime'
import type { PlaytimeInterval } from '@shared/playtime'
import { invoke } from '../bridge'
import { Button, IconButton } from '../components/ui/Button'
import { t } from '../i18n/t'
import { dateKey, localDay, shiftDay } from '../lib/playtime'

const fullDate = new Intl.DateTimeFormat('ru', { dateStyle: 'full', timeZone: 'UTC' })
const shortDate = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const weekday = new Intl.DateTimeFormat('ru', { weekday: 'short', timeZone: 'UTC' })

function duration(ms: number): string {
  if (ms > 0 && ms < 60_000) return t('playtime.underMinute')
  const minutes = Math.floor(ms / 60_000)
  const hours = Math.floor(minutes / 60)
  return hours ? t('playtime.hours', { hours, minutes: minutes % 60 }) : t('playtime.minutes', { minutes })
}

function dayIntervals(intervals: readonly PlaytimeInterval[], day: string) {
  const range = localDay(day)
  return intervals.flatMap((interval) => clipPlaytime(interval, range) ?? [])
    .sort((a, b) => a.start - b.start || a.end - b.end)
}

export function PlaytimeScreen({ playtime }: { playtime: LauncherBridge['playtime'] }) {
  const [today, setToday] = useState(() => dateKey(new Date()))
  const [selected, setSelected] = useState<string>()
  const [snapshot, setSnapshot] = useState<{ selected: string | undefined; intervals: PlaytimeInterval[] }>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const day = selected && selected < today ? selected : today
  const weekStart = shiftDay(today, -6)

  useEffect(() => {
    let cancelled = false
    async function refresh() {
      const current = dateKey(new Date())
      const recent = shiftDay(current, -6)
      const currentRange = localDay(current)
      const older = selected && selected < recent ? localDay(selected) : undefined
      const [recentResult, olderResult] = await Promise.all([
        invoke(() => playtime.intervals({ start: localDay(recent).start, end: currentRange.end })),
        older && invoke(() => playtime.intervals(older)),
      ])
      if (cancelled) return
      setToday(current)
      if (!recentResult.ok || (olderResult && !olderResult.ok)) {
        setFailed(true)
      } else {
        setFailed(false)
        setSnapshot({ selected, intervals: [...recentResult.value, ...(olderResult?.value ?? [])] })
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 5_000)
    window.addEventListener('focus', refresh)
    return () => {
      cancelled = true
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [playtime, selected, attempt])

  const intervals = snapshot?.intervals
  const dayReady = intervals && (day >= weekStart || snapshot?.selected === selected)
  const sessions = useMemo(() => dayIntervals(intervals ?? [], day), [intervals, day])
  const week = Array.from({ length: 7 }, (_, index) => shiftDay(weekStart, index))
  const totals = week.map((date) => totalPlaytime(dayIntervals(intervals ?? [], date)))
  const scale = Math.max(...totals, 1)
  const range = localDay(day)
  const span = range.end - range.start
  const percent = (time: number) => `${span > 0 ? (time - range.start) / span * 100 : 0}%`
  const changedOffset = new Date(range.start).getTimezoneOffset() !== new Date(range.end - 1).getTimezoneOffset()
  const timeFormatter = new Intl.DateTimeFormat('ru', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    ...(changedOffset ? { timeZoneName: 'shortOffset' } : {}),
  })
  const time = (ms: number) => ms === range.end ? '24:00' : timeFormatter.format(ms)

  return (
    <div className="playtime">
      <header className="playtime-header">
        <h1>{t('nav.playtime')}</h1>
        <span tabIndex={0} role="img" aria-label={t('playtime.local')} className="playtime-info group">
          <Info size={16} aria-hidden />
          <span role="tooltip">{t('playtime.local')}</span>
        </span>
      </header>
      <section aria-label={t('playtime.day')}>
        <div className="playtime-day-header">
          <div className="playtime-date">
            <IconButton label={t('playtime.previous')} disabled={day === '0001-01-01'} onClick={() => setSelected(shiftDay(day, -1))}>
              <ChevronLeft size={17} aria-hidden />
            </IconButton>
            <input aria-label={t('playtime.date')} type="date" min="0001-01-01" max={today} value={day}
              onChange={(event) => {
                const value = event.currentTarget.value
                if (/^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '0001-01-01' && value <= today) setSelected(value)
              }} />
            <IconButton label={t('playtime.next')} disabled={day === today} onClick={() => setSelected(shiftDay(day, 1))}>
              <ChevronRight size={17} aria-hidden />
            </IconButton>
            {day !== today && <Button variant="ghost" onClick={() => setSelected(undefined)}>{t('playtime.today')}</Button>}
          </div>
          <strong className="playtime-total" aria-label={dayReady ? `${fullDate.format(new Date(day))}, ${duration(totalPlaytime(sessions))}` : undefined}>
            {dayReady ? duration(totalPlaytime(sessions)) : '—'}
          </strong>
        </div>

        <div className="playtime-timeline" aria-hidden="true">
          <div className="playtime-track">
            {sessions.map((session, index) => (
              <span className="playtime-block" key={index}
                style={{ left: percent(session.start), width: `${(session.end - session.start) / span * 100}%` }}
                title={`${time(session.start)} – ${time(session.end)}`} />
            ))}
            {[6, 12, 18].map((hour) => (
              <span className="playtime-tick" key={hour} style={{ left: percent(new Date(`${day}T${String(hour).padStart(2, '0')}:00:00`).getTime()) }} />
            ))}
          </div>
          <div className="playtime-axis">
            {[0, 6, 12, 18, 24].map((hour) => (
              <span key={hour} style={{ left: hour === 24 ? '100%' : percent(new Date(`${day}T${String(hour).padStart(2, '0')}:00:00`).getTime()) }}>
                {String(hour).padStart(2, '0')}:00
              </span>
            ))}
          </div>
        </div>
        {failed && <div className="playtime-empty" role="status">{t('playtime.failed')} <Button onClick={() => setAttempt((value) => value + 1)}>{t('playtime.retry')}</Button></div>}
        {!failed && !dayReady && <div className="playtime-empty" role="status">{t('playtime.loading')}</div>}
        {!failed && dayReady && !sessions.length && (
          <div className="playtime-empty"><Clock size={20} aria-hidden />{t('playtime.empty')}</div>
        )}
        {dayReady && !!sessions.length && (
          <ul className="playtime-sessions">
            {sessions.map(({ sessionId, start, end, version, target }) => (
              <li key={`${sessionId}:${start}:${end}`}>
                <span className="playtime-hours">{time(start)} – {time(end)}</span>
                <span className="playtime-version">{version}</span>
                {target && <span className="playtime-target" title={t(`playtime.${target.kind}`)}>{target.name}</span>}
                <span className="playtime-length">{duration(end - start)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="playtime-week" className="playtime-week">
        <h2 id="playtime-week">{t('playtime.week')}</h2>
        <div className="playtime-week-days">
          {week.map((date, index) => {
            const stamp = new Date(date)
            const total = totals[index] ?? 0
            return (
              <Button key={date} className="playtime-week-day" aria-pressed={date === day}
                aria-label={`${fullDate.format(stamp)}, ${intervals ? duration(total) : '—'}`}
                onClick={() => setSelected(date === today ? undefined : date)}>
                <span className="playtime-week-label">{date === today ? t('playtime.today') : weekday.format(stamp)}<span>{shortDate.format(stamp)}</span></span>
                <strong>{intervals ? duration(total) : '—'}</strong>
                <span className="playtime-week-track" aria-hidden="true"><span style={{ width: `${total / scale * 100}%` }} /></span>
              </Button>
            )
          })}
        </div>
      </section>
    </div>
  )
}
