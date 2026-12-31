import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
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
      let stderr = ''
      const trace = join(dir, 'observer-test.log')
      let scriptWasPresent = false
      const observer = new BackgroundPlaytime(dir, (file, args, options) => {
        if (process.platform === 'win32') {
          const script = Buffer.from(options.env?.['MCWL_PLAYTIME_SOURCE'] ?? '', 'base64').toString('utf8')
          scriptWasPresent = script.includes('QueryUnbiasedInterruptTime')
        }
        const child = spawn(file, args, {
          ...options, env: { ...process.env, ...options.env, MCWL_PLAYTIME_TEST_TRACE: trace },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text })
        child.stdout.setEncoding('utf8').on('data', (text: string) => { stderr += text })
        return child
      })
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
      if (process.platform === 'win32') expect(scriptWasPresent, 'the Windows observer script must be bundled').toBe(true)
      await vi.waitFor(async () => {
        const sample = observer.read(id).at(-1)
        const evidence = await readFile(trace, 'utf8').catch(() => '')
        expect(sample ? sample.end - sample.start : 0,
          `observer exit=${child?.exitCode}, ${sample ? 'readable checkpoint' : 'checkpoint unavailable'}\n${stderr}\n${evidence}`).toBeGreaterThanOrEqual(200)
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
