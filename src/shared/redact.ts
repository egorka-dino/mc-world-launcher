/**
 * Redaction for logs and diagnostics (ARCHITECTURE §8, spec FR-07). Offline sessions carry no real secrets, but the
 * launcher still never writes tokens, codes or the user's home path anywhere: future sessions and third-party output
 * (game arguments, HTTP errors) can contain them.
 */
export const REDACTED = '<redacted>'

// Bounded repeats keep the regexes linear on long lines.
// A bare `code` is NOT a secret key: it would hide error codes ("code":"DISK_FULL") and mangle paths such as
// `commons-codec-1.16.0.jar`. Only credential-like codes are matched.
const SECRET_KEY = '(?:[\\w.-]{0,40}(?:token|secret|password|passwd|authorization|refresh|(?:user|device|auth|verification)[_-]?code)[\\w.-]{0,40})'

export interface RedactOptions {
  /** The user's home directory; every occurrence becomes `~`. Empty/undefined disables it. */
  home?: string | undefined
}

export type Redactor = (text: string) => string

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function createRedactor(options: RedactOptions = {}): Redactor {
  const home = options.home && options.home.length > 1 ? options.home.replace(/[\\/]+$/, '') : undefined
  const homeRe = home ? new RegExp(escapeRegExp(home), 'g') : undefined

  // JSON-ish: "refresh_token":"abc", 'user_code': 'ABCD-EFGH' (double or single quotes, escapes respected)
  const jsonPair = new RegExp(`((["'])${SECRET_KEY.slice(3, -1)}\\2\\s*:\\s*)(["'])(?:(?!\\3)[^\\\\]|\\\\.)*\\3`, 'gi')
  // `--accessToken x`, `--accessToken=x`, `--token "x y"`, also inside a JSON-escaped string (`\"x y\"`)
  const cliArg = /(--(?:access-?token|token|refresh-?token|password|secret)(?:=|\s+))(?!<redacted>)(\\?["'][^"']*?\\?["']|\S+)/gi
  const bearer = /\b(Authorization\s*[:=]\s*)?\b(Bearer|Basic)\s+(?!<redacted>)[A-Za-z0-9._~+/=-]{6,}/gi
  const jwt = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g
  // key=value / key: value in plain text, quoted or not (query strings, env dumps, `accessToken="x y"`, "user_code: ABCD-EFGH")
  const pair = new RegExp(`\\b(${SECRET_KEY})(\\s*[=:]\\s*)(?!<redacted>|Bearer\\b|Basic\\b|\\s)(?:\\\\?(["'])[^"']*?\\\\?\\3|[^\\s"'&,;\\\\]+)`, 'gi')

  // The key of the pictures of the MC World catalog (`?ticket=…`).
  const ticket = /([?&]ticket=)(?!<redacted>)[^\s"'&#]+/gi

  // Cheap pre-check: most lines contain nothing worth rewriting.
  const interesting = /eyJ|token|secret|password|passwd|authorization|refresh|user[_-]?code|device[_-]?code|auth[_-]?code|verification[_-]?code|bearer|basic|ticket=|--/i

  return (text: string): string => {
    if (!interesting.test(text) && !homeRe) return text
    let out = text
    if (!interesting.test(text)) return homeRe ? out.replace(homeRe, '~') : out
    out = out.replace(jwt, REDACTED)
    out = out.replace(bearer, (_m, prefix: string | undefined, scheme: string) => `${prefix ?? ''}${scheme} ${REDACTED}`)
    out = out.replace(cliArg, `$1${REDACTED}`)
    out = out.replace(jsonPair, `$1$3${REDACTED}$3`)
    out = out.replace(ticket, `$1${REDACTED}`)
    out = out.replace(pair, `$1$2${REDACTED}`)
    if (homeRe) out = out.replace(homeRe, '~')
    return out
  }
}
