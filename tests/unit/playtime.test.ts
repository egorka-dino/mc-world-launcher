import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FilePlaytimeStore } from '../../src/adapters/playtime'
import type { GameProcessHandle } from '../../src/core/ports'
import { Playtime } from '../../src/core/services/Playtime'
import { dateKey, localDay, shiftDay } from '../../src/renderer/lib/playtime'
import { clipPlaytime, totalPlaytime } from '../../src/shared/playtime'

const origin = Date.UTC(2026, 11, 31, 12)
const range = { start: 0, end: origin + 2 * 86_400_000 }
const dirs: string[] = []
const initialZone = process.env['TZ']

afterEach(() => {
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  if (initialZone === undefined) delete process.env['TZ']
  else process.env['TZ'] = initialZone
})

function testHistory() {
  vi.useFakeTimers()
  const dir = mkdtempSync(join(tmpdir(), 'mcwl-test-playtime-'))
  dirs.push(dir)
  const file = join(dir, 'playtime.json')
  let wall = origin
  let monotonic = 0
  const reopen = () => new Playtime(new FilePlaytimeStore(file), () => ({ wall, monotonic }))
  return {
    file,
    dir,
    history: reopen(),
    reopen,
    elapse(ms: number, clockAdjustment = 0) {
      wall += ms + clockAdjustment
      monotonic += ms
      vi.advanceTimersByTime(ms)
    },
    jump(ms: number) { wall += ms },
  }
}

function child(pid = 42) {
  let exit: (() => void) | undefined
  const handle: GameProcessHandle = {
    pid,
    onOutput() {},
    onExit(cb) { exit = () => cb(0, null) },
    kill() { exit?.() },
  }
  return handle
}

describe('local playtime', () => {
  it('starts on process spawn, includes the running game and ends on exit', () => {
    const { history, elapse, reopen } = testHistory()
    const game = child()
    history.track(game, '1.21.1', { kind: 'server', name: 'Мастерская' })
    elapse(3_000)
    expect(totalPlaytime(history.intervals(range))).toBe(3_000)
    elapse(1_000)
    game.kill()
    elapse(5_000)
    expect(reopen().intervals(range)).toEqual([
      { start: origin, end: origin + 4_000, version: '1.21.1', target: { kind: 'server', name: 'Мастерская' }, sessionId: expect.any(String) },
    ])
  })

  it('keeps the durable checkpoint after a crash or power loss and never fills in the gap', () => {
    const { history, elapse, jump, reopen } = testHistory()
    const game = child()
    const id = history.track(game, '1.21.11', { kind: 'world', name: 'Сид 457' })
    elapse(5_000)
    const recovered = reopen()
    jump(6 * 3_600_000)
    expect(totalPlaytime(recovered.intervals(range))).toBe(5_000)
    // Only a process already identified by LaunchService can resume an existing session.
    const orphan = child()
    recovered.track(orphan, '1.21.11', undefined, id, true)
    elapse(5_000)
    elapse(200)
    orphan.kill()
    const intervals = recovered.intervals(range)
    expect(intervals.map(({ sessionId, target }) => [sessionId, target?.name])).toEqual([[id, 'Сид 457'], [id, 'Сид 457']])
    expect(totalPlaytime(intervals)).toBe(10_000)
    expect(intervals[1]?.start).toBe(origin + 5_000 + 6 * 3_600_000)
  })

  it('excludes sleep and keeps the last confirmed endpoint when the game exits while asleep', () => {
    const { history, elapse, jump } = testHistory()
    const game = child()
    history.track(game, '26.3')
    elapse(5_000)
    history.suspend()
    jump(8 * 3_600_000)
    game.kill()
    history.resume()
    expect(totalPlaytime(history.intervals(range))).toBe(5_000)
  })

  it('starts a new interval on resume even when a short sleep would fit between checkpoints', () => {
    const { history, elapse, jump } = testHistory()
    const game = child()
    history.track(game, '26.3')
    elapse(5_000)
    history.suspend()
    jump(2_000)
    history.resume()
    elapse(5_000)
    game.kill()
    expect(history.intervals(range).map(({ start, end }) => [start - origin, end - origin])).toEqual([[0, 5_000], [7_000, 12_000]])
  })

  it('does not bridge a missing suspend event or a wall-clock jump', () => {
    const { history, elapse } = testHistory()
    const game = child()
    history.track(game, '26.3')
    elapse(5_000)
    elapse(5_000, 3_600_000)
    elapse(5_000)
    game.kill()
    expect(totalPlaytime(history.intervals(range))).toBe(10_000)
  })

  it('does not extend an adopted game after its PID disappears between polls', () => {
    const { history, elapse } = testHistory()
    let alive = true
    const game = { ...child(), isAlive: () => alive }
    history.track(game, '26.3', undefined, undefined, true)
    elapse(5_000)
    alive = false
    elapse(200)
    expect(totalPlaytime(history.intervals(range))).toBe(5_000)
    game.kill()
  })

  it('unions partially overlapping and nested games', () => {
    const { history, elapse } = testHistory()
    const a = child(1)
    const b = child(2)
    const c = child(3)
    history.track(a, 'A')
    elapse(2_000)
    history.track(b, 'B')
    history.track(c, 'C')
    elapse(1_000)
    c.kill()
    elapse(2_000)
    a.kill()
    elapse(2_000)
    b.kill()
    expect(history.intervals(range)).toHaveLength(3)
    expect(totalPlaytime(history.intervals(range))).toBe(7_000)
  })

  it('replaces a broken history atomically and reopens it from the same directory', () => {
    const { file, dir, reopen, elapse } = testHistory()
    writeFileSync(file, '{broken JSON')
    const afterUpdate = reopen()
    expect(afterUpdate.intervals(range)).toEqual([])
    const game = child()
    afterUpdate.track(game, '26.3')
    elapse(5_000)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ schema: 1, sessions: [{ version: '26.3' }] })
    const backups = readdirSync(dir).filter((name) => name.startsWith('playtime.json.backup-'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dir, backups[0]!), 'utf8')).toBe('{broken JSON')
    expect(totalPlaytime(reopen().intervals(range))).toBe(5_000)
    game.kill()
  })

  it('merges background samples after closing the launcher without duplicating intervals on reopen', async () => {
    const { file } = testHistory()
    const base = new FilePlaytimeStore(file)
    const disk = [{ start: origin + 2_000, end: origin + 47_000 }]
    const start = vi.fn(async () => undefined)
    const background = { start, read: () => disk }
    let elapsed = 0
    const playtime = new Playtime(base, () => ({ wall: origin + elapsed, monotonic: elapsed }), background)
    const game = child()
    const id = playtime.track(game, '26.3')
    playtime.startObserver(game.pid, id)
    await playtime.observersReady()
    elapsed = 3_000
    game.kill()
    const reopened = new Playtime(base, () => ({ wall: origin + 33_000, monotonic: 0 }), background)
    const adopted = child()
    reopened.track(adopted, '26.3', undefined, id, true)
    expect(start).toHaveBeenCalledTimes(1)
    expect(reopened.intervals(range)).toEqual([
      { start: origin, end: origin + 47_000, version: '26.3', sessionId: id },
    ])
    adopted.kill()
  })

  it('keeps the game independent from failed writes and retries when storage is back', () => {
    const { file, dir, reopen, elapse } = testHistory()
    const fileStore = new FilePlaytimeStore(dir)
    expect(fileStore.save({ schema: 1, sessions: [] })).toBe(false)
    const valid = new FilePlaytimeStore(file)
    const save = vi.fn(valid.save.bind(valid)).mockReturnValueOnce(false)
    const history = new Playtime({ load: () => valid.load(), save })
    const game = child()
    history.track(game, '26.3')
    expect(save).toHaveBeenCalledTimes(1)
    elapse(5_000)
    expect(save).toHaveBeenCalledTimes(2)
    expect(reopen()).toBeInstanceOf(Playtime)
    game.kill()
  })
})

describe('calendar day ranges', () => {
  it('splits a midnight crossing and reinterprets the same instants after a time-zone change', () => {
    const game = { start: Date.parse('2026-12-31T23:40:00Z'), end: Date.parse('2027-01-01T00:10:00Z') }
    process.env['TZ'] = 'Etc/UTC'
    expect(totalPlaytime([clipPlaytime(game, localDay('2026-12-31'))!])).toBe(20 * 60_000)
    expect(totalPlaytime([clipPlaytime(game, localDay('2027-01-01'))!])).toBe(10 * 60_000)
    process.env['TZ'] = 'Europe/Minsk'
    expect(dateKey(new Date(game.start))).toBe('2027-01-01')
    expect(clipPlaytime(game, localDay('2026-12-31'))).toBeUndefined()
    expect(clipPlaytime(game, localDay('2027-01-01'))).toEqual(game)
  })

  it('counts actual minutes across both daylight-saving transitions', () => {
    process.env['TZ'] = 'America/New_York'
    const spring = localDay('2026-03-08')
    const fall = localDay('2026-11-01')
    expect(spring.end - spring.start).toBe(23 * 3_600_000)
    expect(fall.end - fall.start).toBe(25 * 3_600_000)
    expect(shiftDay('2026-03-08', 1)).toBe('2026-03-09')
    const repeatedHour = { start: Date.parse('2026-11-01T01:15:00-04:00'), end: Date.parse('2026-11-01T01:15:00-05:00') }
    expect(totalPlaytime([clipPlaytime(repeatedHour, fall)!])).toBe(3_600_000)
  })
})
