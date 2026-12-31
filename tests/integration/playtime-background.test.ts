import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { compileWindowsPlaytime } from '../../build/windows-playtime.mjs'
import { BackgroundPlaytime } from '../../src/adapters/playtime/background'
import { PLAYTIME_PROCESS_TAG } from '../../src/core/services/Playtime'

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'win32')('OS playtime observer', () => {
  it.each(['exit', 'observer crash', 'unwritable history'] as const)('handles %s without leaving a watcher after the game', async (scenario) => {
    const dir = await mkdtemp(join(tmpdir(), 'mcwl background '))
    const id = randomUUID()
    const game = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e4)', '--', PLAYTIME_PROCESS_TAG + id], {
      stdio: 'ignore', windowsHide: true,
    })
    const exit = once(game, 'exit')
    try {
      await once(game, 'spawn')
      const binary = join(dir, 'playtime-watch.exe')
      if (process.platform === 'win32') compileWindowsPlaytime(binary)
      const observer = new BackgroundPlaytime(dir, binary)
      if (scenario === 'exit') {
        const wrongId = randomUUID()
        const wrong = await observer.start(game.pid!, wrongId, 250, 5_000, 250)
        expect(wrong?.exitCode).toEqual(expect.any(Number))
        expect(observer.read(wrongId)).toEqual([])
      }
      if (scenario === 'unwritable history') {
        await mkdir(join(dir, id + '.json'))
        const pending = observer.start(game.pid!, id, 250, 5_000, 250)
        await delay(1_000)
        game.kill()
        const child = await pending
        expect(child?.exitCode).toEqual(expect.any(Number))
        expect(observer.read(id)).toEqual([])
        return
      }
      const child = await observer.start(game.pid!, id, 250, 5_000, 250)
      expect(child?.pid).toBeGreaterThan(0)
      await vi.waitFor(() => {
        const sample = observer.read(id).at(-1)
        expect(sample ? sample.end - sample.start : 0,
          `observer exit=${child?.exitCode}, ${sample ? 'readable checkpoint' : 'checkpoint unavailable'}`).toBeGreaterThanOrEqual(200)
      }, { timeout: 5_000, interval: 100 })
      const done = once(child!, 'exit')
      if (scenario === 'observer crash') {
        child!.kill('SIGKILL')
        await done
        expect(game.exitCode).toBeNull()
      } else {
        game.kill()
        await exit
        await done
      }
      const frozen = observer.read(id)
      expect(frozen.length).toBeGreaterThan(0)
      await delay(500)
      expect(observer.read(id)).toEqual(frozen)
    } finally {
      if (game.exitCode === null && game.signalCode === null) game.kill()
      await exit
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }, 65_000)
})
