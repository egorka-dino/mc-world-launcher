import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import type { ServerProcess } from '@core/services/HostedServer'

/** Starts the server JVM with piped stdio (stdin carries `stop`), no console window on Windows. */
export function spawnServer(javaPath: string, args: string[], cwd: string): ServerProcess {
  const child = spawn(javaPath, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: false })
  const lineListeners: ((stream: 'stdout' | 'stderr', line: string) => void)[] = []
  for (const stream of ['stdout', 'stderr'] as const) {
    const rl = createInterface({ input: child[stream] })
    rl.on('line', (line) => {
      for (const cb of lineListeners) cb(stream, line)
    })
  }
  const exitListeners: ((code: number | null, signal: string | null) => void)[] = []
  let exited: [number | null, string | null] | null = null
  const onExit = (code: number | null, signal: string | null) => {
    if (exited) return
    exited = [code, signal]
    for (const cb of exitListeners) cb(code, signal)
  }
  child.on('exit', onExit)
  child.on('error', (e) => {
    for (const cb of lineListeners) cb('stderr', `failed to start Java: ${e.message}`)
    onExit(null, 'spawn-error')
  })
  child.stdin.on('error', () => undefined)
  return {
    pid: child.pid ?? -1,
    write: (text) => {
      if (!child.stdin.destroyed) child.stdin.write(text)
    },
    onLine: (cb) => void lineListeners.push(cb),
    onExit: (cb) => {
      if (exited) cb(exited[0], exited[1])
      else exitListeners.push(cb)
    },
    kill: (signal) => {
      if (!exited) child.kill(signal)
    },
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}
