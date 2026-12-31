import { z } from 'zod'

export const playtimeRangeSchema = z.strictObject({
  start: z.number().int().min(-8.64e15).max(8.64e15),
  end: z.number().int().min(-8.64e15).max(8.64e15),
}).refine(({ start, end }) => end >= start)

export type TimeRange = z.infer<typeof playtimeRangeSchema>

export const playtimeTargetSchema = z.strictObject({
  kind: z.enum(['server', 'world']),
  name: z.string().min(1),
})

export type PlaytimeTarget = z.infer<typeof playtimeTargetSchema>

export interface PlaytimeInterval extends TimeRange {
  sessionId: string
  version: string
  target?: PlaytimeTarget
}

export function clipPlaytime<T extends TimeRange>(interval: T, range: TimeRange): T | undefined {
  const start = Math.max(interval.start, range.start)
  const end = Math.min(interval.end, range.end)
  return start < end ? { ...interval, start, end } : undefined
}

/** The wall-clock span of the union, even if several games ran at once. */
export function totalPlaytime(intervals: readonly TimeRange[]): number {
  let total = 0
  let coveredUntil = -Infinity
  for (const { start, end } of intervals.toSorted((a, b) => a.start - b.start)) {
    const uncoveredStart = Math.max(coveredUntil, start)
    if (end > uncoveredStart) total += end - uncoveredStart
    coveredUntil = Math.max(coveredUntil, end)
  }
  return total
}
