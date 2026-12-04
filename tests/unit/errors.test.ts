import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ERROR_MESSAGES,
  ERROR_CODES,
  LauncherError,
  isLauncherError,
  publicError,
  publicErrorSchema,
  toPublicError,
} from '../../src/shared/errors'

const errno = (code: string, message = code): NodeJS.ErrnoException => Object.assign(new Error(message), { code })

describe('toPublicError: errno mapping', () => {
  it.each([
    ['ENOSPC', 'DISK_FULL'],
    ['EDQUOT', 'DISK_FULL'],
    ['EACCES', 'PERMISSION_DENIED'],
    ['EPERM', 'PERMISSION_DENIED'],
    ['EROFS', 'PERMISSION_DENIED'],
    ['ENOTFOUND', 'NETWORK_OFFLINE'],
    ['ECONNREFUSED', 'NETWORK_OFFLINE'],
    ['ETIMEDOUT', 'NETWORK_OFFLINE'],
    ['ECONNRESET', 'NETWORK_OFFLINE'],
    ['EAI_AGAIN', 'NETWORK_OFFLINE'],
    ['UND_ERR_CONNECT_TIMEOUT', 'NETWORK_OFFLINE'],
  ])('%s → %s', (code, expected) => {
    expect(toPublicError(errno(code)).code).toBe(expected)
  })

  it('maps a random Error and non-errors to UNKNOWN', () => {
    expect(toPublicError(new Error('boom')).code).toBe('UNKNOWN')
    expect(toPublicError('a string').code).toBe('UNKNOWN')
    expect(toPublicError({ code: 'EWHATEVER' }).code).toBe('UNKNOWN')
    expect(toPublicError(null).code).toBe('UNKNOWN')
    expect(toPublicError(undefined).code).toBe('UNKNOWN')
  })

  it('finds the errno inside the cause chain (undici: TypeError fetch failed → cause ENOTFOUND)', () => {
    const e = new TypeError('fetch failed', { cause: errno('ENOTFOUND', 'getaddrinfo ENOTFOUND piston-meta.mojang.com') })
    expect(toPublicError(e).code).toBe('NETWORK_OFFLINE')
  })

  it('survives circular causes', () => {
    const a: Error & { cause?: unknown } = new Error('a')
    a.cause = a
    expect(toPublicError(a).code).toBe('UNKNOWN')
  })

  it('maps AbortError to CANCELLED and InstallError to INSTALL_INCOMPLETE', () => {
    expect(toPublicError(new DOMException('The operation was aborted', 'AbortError')).code).toBe('CANCELLED')
    expect(toPublicError(Object.assign(new Error('x'), { name: 'InstallError' })).code).toBe('INSTALL_INCOMPLETE')
  })
})

describe('toPublicError: AggregateError (XMCL groups per-file failures)', () => {
  const agg = (...errs: unknown[]) => new AggregateError(errs, 'Some downloads failed')
  it.each([
    ['ENOSPC', 'DISK_FULL'],
    ['ENOTFOUND', 'NETWORK_OFFLINE'],
    ['EACCES', 'PERMISSION_DENIED'],
  ])('%s inside an AggregateError → %s', (code, expected) => {
    expect(toPublicError(agg(new Error('x'), errno(code))).code).toBe(expected)
  })
  it('finds the errno under a cause inside an aggregate inside another cause', () => {
    const e = new Error('install failed', { cause: agg(new TypeError('fetch failed', { cause: errno('ECONNRESET') })) })
    expect(toPublicError(e).code).toBe('NETWORK_OFFLINE')
  })
  it('the most actionable problem wins when several are present: disk full > permission > network', () => {
    expect(toPublicError(agg(errno('ENOTFOUND'), errno('ENOSPC'), errno('EACCES'))).code).toBe('DISK_FULL')
    expect(toPublicError(agg(errno('ENOTFOUND'), errno('EACCES'))).code).toBe('PERMISSION_DENIED')
  })
  it('cancellation and a LauncherError beat everything else', () => {
    expect(toPublicError(agg(errno('ENOSPC'), new DOMException('x', 'AbortError'))).code).toBe('CANCELLED')
    expect(toPublicError(agg(errno('ENOSPC'), new LauncherError('CHECKSUM_MISMATCH'))).code).toBe('CHECKSUM_MISMATCH')
  })
  it('the technical details name the members (the aggregate itself has an empty message)', () => {
    const d = toPublicError(new AggregateError([errno('ENOTFOUND', 'getaddrinfo ENOTFOUND resources.download.minecraft.net'), errno('EACCES')], '')).details
    expect(d).toContain('AggregateError (2)')
    expect(d).toContain('resources.download.minecraft.net')
  })
  it('survives cycles through members', () => {
    const a: AggregateError = new AggregateError([], 'a')
    a.errors.push(a, errno('ENOSPC'))
    expect(toPublicError(a).code).toBe('DISK_FULL')
  })
})

describe('LauncherError', () => {
  it('keeps its code, params and cause and wins over errno found deeper', () => {
    const e = new LauncherError('JAVA_WRONG_VERSION', { cause: errno('ENOSPC'), params: { required: 21, found: 17 } })
    expect(isLauncherError(e)).toBe(true)
    expect(e.message).toBe(DEFAULT_ERROR_MESSAGES.JAVA_WRONG_VERSION)
    expect(toPublicError(e)).toMatchObject({ code: 'JAVA_WRONG_VERSION', params: { required: 21, found: 17 } })
  })

  it('is found when wrapped by another error', () => {
    const wrapped = new Error('outer', { cause: new LauncherError('CHECKSUM_MISMATCH') })
    expect(toPublicError(wrapped).code).toBe('CHECKSUM_MISMATCH')
  })

  it('uses explicit details over the cause message', () => {
    expect(toPublicError(new LauncherError('LAUNCH_FAILED', { details: 'spawn ENOENT /x/java' })).details).toBe('spawn ENOENT /x/java')
  })
})

describe('toPublicError: message lookup and redaction', () => {
  it('uses the injected message lookup', () => {
    const t = (code: string) => `ru:${code}`
    expect(toPublicError(errno('ENOSPC'), t).message).toBe('ru:DISK_FULL')
  })

  it('passes technical details through the injected redact function', () => {
    const out = toPublicError(new Error('failed at /Users/kid/secret'), undefined, (s) => s.replaceAll('/Users/kid', '~'))
    expect(out.details).toBe('Error: failed at ~/secret')
  })

  it('omits details when they would repeat the message', () => {
    expect(toPublicError(new LauncherError('DISK_FULL')).details).toBeUndefined()
  })

  it('describes non-Error throwables as details', () => {
    expect(toPublicError('plain string').details).toBe('plain string')
    expect(toPublicError({ a: 1 }).details).toBe('{"a":1}')
  })

  it('produces a value that passes the IPC schema', () => {
    for (const e of [errno('ENOSPC'), new Error('x'), new LauncherError('GAME_CRASHED', { params: { code: 1 } })]) {
      expect(publicErrorSchema.safeParse(toPublicError(e)).success).toBe(true)
    }
  })
})

describe('error codes', () => {
  it('has a message for every code and no AUTH codes (offline-only sessions)', () => {
    for (const code of ERROR_CODES) expect(DEFAULT_ERROR_MESSAGES[code]).toBeTruthy()
    expect(ERROR_CODES.some((c) => c.startsWith('AUTH_'))).toBe(false)
    expect(ERROR_CODES).toEqual(expect.arrayContaining(['NICKNAME_REQUIRED', 'NICKNAME_INVALID', 'CANCELLED', 'INVALID_INPUT', 'GAME_DIR_FORBIDDEN']))
  })

  it('publicError builds known errors with params', () => {
    expect(publicError('GAME_CRASHED', { code: 3 })).toEqual({ code: 'GAME_CRASHED', message: DEFAULT_ERROR_MESSAGES.GAME_CRASHED, params: { code: 3 } })
    expect(publicError('UNKNOWN')).toEqual({ code: 'UNKNOWN', message: DEFAULT_ERROR_MESSAGES.UNKNOWN })
  })
})
