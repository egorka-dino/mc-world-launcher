import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { LauncherError } from '@shared/errors'

const host = '127.0.0.1'

export function createPkce() {
  const verifier = randomBytes(32).toString('base64url')
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    state: randomBytes(32).toString('base64url'),
  }
}

export async function listenForCallback(state: string, timeoutMs = 180_000) {
  let complete: (code: string | null) => void = () => undefined
  const result = new Promise<string | null>((resolve) => { complete = resolve })
  const expectedState = Buffer.from(state)
  let redirectUri = ''
  let done = false
  function finish(code: string | null) {
    if (done) return
    done = true
    clearTimeout(timer)
    server.close()
    complete(code)
  }
  const server = createServer({ headersTimeout: 5000, requestTimeout: 5000, maxHeaderSize: 8192 }, (req, res) => {
    const reply = (status: number, message: string) => {
      res.writeHead(status, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        Connection: 'close',
      }).end(message)
    }
    const callback = new URL(redirectUri)
    if (done || req.method !== 'GET' || req.headers.host !== callback.host || !req.url?.startsWith('/callback?')) {
      reply(404, 'Страница не найдена.')
      return
    }
    const query = new URLSearchParams(req.url.slice('/callback?'.length))
    const received = Buffer.from(query.get('state') ?? '')
    if (query.getAll('state').length !== 1 || received.length !== expectedState.length || !timingSafeEqual(received, expectedState)) {
      reply(400, 'Не удалось подтвердить вход.')
      return
    }
    const code = query.get('code')
    if (code && query.getAll('code').length === 1 && !query.has('error')) {
      reply(200, 'Код получен. Вернись в MC World Launcher.')
      finish(code)
    } else if (query.has('error') && !query.has('code')) {
      reply(200, 'Вход отменён. Вернись в MC World Launcher.')
      finish(null)
    } else {
      reply(400, 'Код входа не получен.')
    }
  })
  server.setTimeout(5000, (socket) => socket.destroy())
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, host, resolve)
    })
  } catch {
    server.close()
    throw new LauncherError('ACCOUNT_LOGIN_FAILED')
  }
  server.on('error', () => finish(null))
  redirectUri = `http://${host}:${(server.address() as AddressInfo).port}/callback`
  const timer = setTimeout(() => finish(null), timeoutMs)
  return { redirectUri, result, close: () => finish(null) }
}
