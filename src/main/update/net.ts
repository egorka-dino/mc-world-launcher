/** Network helpers of the updater: redirects stay on HTTPS and on GitHub, bodies are read with a hard size limit. */

export class NetError extends Error {}

const MAX_REDIRECTS = 5
const isGithubHost = (host: string): boolean => host === 'github.com' || host.endsWith('.githubusercontent.com')

/**
 * `fetch` that follows redirects itself. The first URL is whatever the caller passes (a constant, or the e2e test server);
 * every redirect target must be HTTPS and either on the same host or on a GitHub host. Never sends cookies or credentials.
 */
export async function safeFetch(url: string, init: RequestInit, fetchImpl: typeof fetch = fetch): Promise<Response> {
  let current = new URL(url)
  const first = current.host
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchImpl(current.href, { ...init, redirect: 'manual', credentials: 'omit' })
    if (res.status < 300 || res.status >= 400) return res
    const location = res.headers.get('location')
    await res.body?.cancel().catch(() => undefined)
    if (!location) throw new NetError('a redirect without a target')
    const next = new URL(location, current)
    if (next.protocol !== 'https:') throw new NetError('a redirect to a non-HTTPS address')
    if (next.host !== first && !isGithubHost(next.hostname)) throw new NetError(`a redirect to a host that is not allowed: ${next.hostname}`)
    current = next
  }
  throw new NetError('too many redirects')
}

/** Reads a body up to `max` bytes; fails as soon as it is exceeded (a header may lie, the stream cannot). */
export async function readLimited(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? '0')
  if (declared > max) throw new NetError('the response is too large')
  if (!res.body) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length
    if (total > max) {
      throw new NetError('the response is too large')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
