import { z } from 'zod'

/**
 * Every error code the launcher can show (ARCHITECTURE §9). The renderer maps a code to its Russian
 * title / hint / action (DESIGN §6.3); `PublicError.message` is a short English fallback for logs and diagnostics.
 *
 * Additions to ARCHITECTURE §9, decided in S02: `CANCELLED` (install aborted by the user), `INVALID_INPUT`
 * (an IPC payload failed validation).
 */
export const ERROR_CODES = [
  'NETWORK_OFFLINE',
  'MANIFEST_UNAVAILABLE',
  'DOWNLOAD_FAILED',
  'CHECKSUM_MISMATCH',
  'DISK_FULL',
  'PERMISSION_DENIED',
  'GAME_DIR_FORBIDDEN',
  'INSTALL_INCOMPLETE',
  'JAVA_NOT_FOUND',
  'JAVA_INVALID',
  'JAVA_WRONG_VERSION',
  'JAVA_WRONG_ARCH',
  'JAVA_DOWNLOAD_FAILED',
  'NICKNAME_REQUIRED',
  'NICKNAME_INVALID',
  'ACCOUNT_NICKNAME_REQUIRED',
  'ACCOUNT_REAUTH_REQUIRED',
  'ACCOUNT_UNAVAILABLE',
  'ACCOUNT_STORAGE_FAILED',
  'ACCOUNT_LOGIN_FAILED',
  'ACCOUNT_LOGOUT_FAILED',
  'WARDROBE_ITEM_MISSING',
  'SCREENSHOT_MISSING',
  'SCREENSHOT_UNREADABLE',
  'MOD_UNAVAILABLE',
  'MOD_DEPENDENCY',
  'ALREADY_RUNNING',
  'LAUNCH_FAILED',
  'SEED_WORLD_CONFLICT',
  'GAME_CRASHED',
  'MOD_FAILED',
  'UPDATE_FAILED',
  'SETTINGS_INVALID',
  'INVALID_INPUT',
  'CANCELLED',
  'FRIENDS_OFFLINE',
  'INVITE_NOT_FOUND',
  'HOST_OFFLINE',
  'NAME_TAKEN',
  'P2P_FAILED',
  'P2P_VPN',
  'SERVER_FAILED',
  'SERVER_BUSY',
  'ADDON_INVALID',
  'ADDON_LOCKED',
  'ADDON_DUPLICATE',
  'ADDON_FAILED',
  'CONFIG_BROKEN',
  'CONFIG_CHANGED',
  'CONFIG_UNREADABLE',
  'SERVER_ADDRESS_INVALID',
  'SERVER_EXISTS',
  'SERVER_MODS_FAILED',
  'JOIN_LINK_INVALID',
  'UNKNOWN',
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]
export const errorCodeSchema = z.enum(ERROR_CODES)

/** Values substituted into the Russian copy, e.g. `{ code: 1 }` for GAME_CRASHED, `{ required: 21, found: 17 }`. */
export type ErrorParams = Record<string, string | number>

export interface PublicError {
  code: ErrorCode
  /** Short English fallback text. The UI shows copy chosen by `code` (+ `params`), not this string. */
  message: string
  /** Technical detail for "Подробнее" and diagnostics. Already redacted by the caller of `toPublicError`. */
  details?: string
  params?: ErrorParams
}

export const publicErrorSchema = z.object({
  code: errorCodeSchema,
  message: z.string(),
  details: z.string().optional(),
  params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
})

/** Message lookup injected into `toPublicError` so shared code has no i18n dependency. */
export type ErrorMessageLookup = (code: ErrorCode, params?: ErrorParams) => string

export const DEFAULT_ERROR_MESSAGES: Record<ErrorCode, string> = {
  NETWORK_OFFLINE: 'No internet connection',
  MANIFEST_UNAVAILABLE: 'The version list is unavailable and there is no cached copy',
  DOWNLOAD_FAILED: 'A download failed',
  CHECKSUM_MISMATCH: 'A downloaded file does not match its checksum',
  DISK_FULL: 'The disk is full',
  PERMISSION_DENIED: 'Permission denied',
  GAME_DIR_FORBIDDEN: 'The game folder is inside another launcher folder',
  INSTALL_INCOMPLETE: 'The installation is incomplete',
  JAVA_NOT_FOUND: 'No suitable Java was found',
  JAVA_INVALID: 'The selected file is not a working Java',
  JAVA_WRONG_VERSION: 'The selected Java has the wrong version',
  JAVA_WRONG_ARCH: 'The selected Java is for a different CPU architecture',
  JAVA_DOWNLOAD_FAILED: 'The Java runtime could not be downloaded',
  NICKNAME_REQUIRED: 'A nickname is required to play',
  NICKNAME_INVALID: 'The nickname must be 3-16 Latin letters, digits or _',
  ACCOUNT_NICKNAME_REQUIRED: 'Choose or change this nickname on MC World',
  ACCOUNT_REAUTH_REQUIRED: 'Sign in to MC World again',
  ACCOUNT_UNAVAILABLE: 'MC World is unavailable',
  ACCOUNT_STORAGE_FAILED: 'Secure account storage is unavailable',
  ACCOUNT_LOGIN_FAILED: 'Could not sign in to MC World',
  ACCOUNT_LOGOUT_FAILED: 'The launcher removed the account but could not revoke it on MC World',
  WARDROBE_ITEM_MISSING: 'This wardrobe item no longer exists on MC World',
  SCREENSHOT_MISSING: 'The screenshot no longer exists or has changed',
  SCREENSHOT_UNREADABLE: 'The screenshot could not be decoded',
  MOD_UNAVAILABLE: 'A compatible file or its dependency is unavailable',
  MOD_DEPENDENCY: 'The change conflicts with an enabled mod or its dependency',
  ALREADY_RUNNING: 'The game is already running or busy',
  LAUNCH_FAILED: 'The game process could not be started',
  SEED_WORLD_CONFLICT: 'An incompatible or unreadable save occupies the seed world folder',
  GAME_CRASHED: 'The game exited with an error',
  MOD_FAILED: 'The game could not start because of a mod',
  UPDATE_FAILED: 'The game could not start after its mods were updated',
  SETTINGS_INVALID: 'The settings are invalid',
  INVALID_INPUT: 'Invalid request',
  CANCELLED: 'Cancelled',
  FRIENDS_OFFLINE: 'The friends coordinator is unreachable',
  INVITE_NOT_FOUND: 'No server has this invite code',
  HOST_OFFLINE: 'The friend\'s server is offline',
  NAME_TAKEN: 'This nickname is already used on the friend\'s server',
  P2P_FAILED: 'No direct connection to the friend\'s computer',
  P2P_VPN: 'No direct connection to the friend\'s computer while a VPN carries the internet traffic',
  SERVER_FAILED: 'The server could not start',
  SERVER_BUSY: 'The files of the server are being changed',
  ADDON_INVALID: 'The file is not a plugin or a mod for this server',
  ADDON_LOCKED: 'The launcher itself manages this plugin',
  ADDON_DUPLICATE: 'It is already on the server',
  ADDON_FAILED: 'The server could not start because of a plugin or a mod',
  CONFIG_BROKEN: 'The settings file has a mistake',
  CONFIG_CHANGED: 'The settings file has changed since it was read',
  CONFIG_UNREADABLE: 'The settings file cannot be opened',
  SERVER_ADDRESS_INVALID: 'The text is not a server address',
  SERVER_EXISTS: 'The server is already in the list',
  SERVER_MODS_FAILED: 'The mods of the server could not be installed',
  JOIN_LINK_INVALID: 'The link does not lead to a server',
  UNKNOWN: 'Unexpected error',
}

export const defaultErrorMessage: ErrorMessageLookup = (code) => DEFAULT_ERROR_MESSAGES[code]

export interface LauncherErrorOptions {
  cause?: unknown
  params?: ErrorParams
  /** Technical detail; defaults to the cause's message. */
  details?: string
}

/** Thrown by services and adapters. Anything else thrown is mapped by `toPublicError`. */
export class LauncherError extends Error {
  readonly code: ErrorCode
  readonly params: ErrorParams | undefined
  readonly details: string | undefined

  constructor(code: ErrorCode, options: LauncherErrorOptions = {}) {
    super(DEFAULT_ERROR_MESSAGES[code], options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'LauncherError'
    this.code = code
    this.params = options.params
    this.details = options.details
  }
}

export function isLauncherError(e: unknown): e is LauncherError {
  return e instanceof LauncherError
}

const NETWORK_ERRNO = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
])

const ERRNO_TO_CODE: Record<string, ErrorCode> = {
  ENOSPC: 'DISK_FULL',
  EDQUOT: 'DISK_FULL',
  EACCES: 'PERMISSION_DENIED',
  EPERM: 'PERMISSION_DENIED',
  EROFS: 'PERMISSION_DENIED',
}

function codeOf(e: unknown): string | undefined {
  if (typeof e === 'object' && e !== null && 'code' in e) {
    const c = (e as { code: unknown }).code
    if (typeof c === 'string') return c
  }
  return undefined
}

function nameOf(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'name' in e && typeof (e as { name: unknown }).name === 'string'
    ? (e as { name: string }).name
    : undefined
}

function causeOf(e: unknown): unknown {
  return typeof e === 'object' && e !== null && 'cause' in e ? (e as { cause: unknown }).cause : undefined
}

/** Walk `e`, its `cause` chain and the members of an `AggregateError` (XMCL groups per-file failures in one), cycle-safe and bounded. */
function* chain(e: unknown): Generator<unknown> {
  const seen = new Set<unknown>()
  const queue: { value: unknown; depth: number }[] = [{ value: e, depth: 0 }]
  while (queue.length > 0 && seen.size < 200) {
    const { value, depth } = queue.shift()!
    if (value === undefined || value === null || depth > 6 || seen.has(value)) continue
    seen.add(value)
    yield value
    const cause = causeOf(value)
    if (cause !== undefined) queue.push({ value: cause, depth: depth + 1 })
    const members = typeof value === 'object' && 'errors' in value && Array.isArray((value as { errors: unknown }).errors) ? (value as { errors: unknown[] }).errors : []
    for (const m of members) queue.push({ value: m, depth: depth + 1 })
  }
}

/** When several different problems are found in one failure, the one the user can act on first wins. */
const PRIORITY: ErrorCode[] = ['DISK_FULL', 'PERMISSION_DENIED', 'NETWORK_OFFLINE']

function classify(e: unknown): { code: ErrorCode; params?: ErrorParams | undefined } {
  const links = [...chain(e)]
  for (const link of links) if (isLauncherError(link)) return { code: link.code, params: link.params }
  if (links.some((l) => nameOf(l) === 'AbortError')) return { code: 'CANCELLED' }
  const found = new Set<ErrorCode>()
  for (const link of links) {
    const c = codeOf(link)
    if (c !== undefined) {
      const mapped = ERRNO_TO_CODE[c]
      if (mapped) found.add(mapped)
      else if (NETWORK_ERRNO.has(c)) found.add('NETWORK_OFFLINE')
    }
  }
  for (const code of PRIORITY) if (found.has(code)) return { code }
  // @xmcl/installer's InstallError carries a list of broken files after the install ran.
  if (links.some((l) => nameOf(l) === 'InstallError')) return { code: 'INSTALL_INCOMPLETE' }
  return { code: 'UNKNOWN' }
}

function describe(e: unknown): string {
  if (typeof AggregateError !== 'undefined' && e instanceof AggregateError) {
    // XMCL's AggregateError has an empty message: the useful text is in its members.
    const parts = e.errors.slice(0, 3).map((m) => (m instanceof Error ? `${m.name}: ${m.message}` : String(m)))
    return `AggregateError (${e.errors.length}): ${parts.join('; ')}${e.errors.length > 3 ? '; …' : ''}`
  }
  if (e instanceof Error) return `${e.name}: ${e.message}`
  try {
    return typeof e === 'string' ? e : JSON.stringify(e)
  } catch {
    return String(e)
  }
}

function detailsOf(e: unknown): string | undefined {
  if (e === undefined || e === null) return undefined
  if (isLauncherError(e)) {
    if (e.details !== undefined) return e.details
    return e.cause === undefined ? undefined : describe(e.cause) // the code already says everything else
  }
  return describe(e)
}

/**
 * Convert anything thrown into the error shape that crosses IPC. `t` supplies the message text and `redact`
 * (S09) is applied to `details` because technical messages can contain home paths or URLs with secrets.
 */
export function toPublicError(
  e: unknown,
  t: ErrorMessageLookup = defaultErrorMessage,
  redact: (text: string) => string = (s) => s,
): PublicError {
  const { code, params } = classify(e)
  const out: PublicError = { code, message: t(code, params) }
  const details = detailsOf(e)
  if (details !== undefined && details !== out.message) out.details = redact(details)
  if (params) out.params = params
  return out
}

/** Build a PublicError for a known code (used by the lifecycle reducer and the controller). */
export function publicError(
  code: ErrorCode,
  params?: ErrorParams,
  t: ErrorMessageLookup = defaultErrorMessage,
): PublicError {
  return params ? { code, message: t(code, params), params } : { code, message: t(code) }
}
