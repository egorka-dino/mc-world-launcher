import type { TimeRange } from '@shared/playtime'

export function dateKey(date: Date): string {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-')
}

export function shiftDay(day: string, offset: number): string {
  // Date-only arithmetic. Moving a day is a calendar operation, even around a change of clocks.
  const date = new Date(`${day}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

export function localDay(day: string): TimeRange {
  return {
    start: new Date(`${day}T00:00:00`).getTime(),
    end: new Date(`${shiftDay(day, 1)}T00:00:00`).getTime(),
  }
}
