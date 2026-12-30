import { seedWorldSchema } from '@shared/seedWorld'
import type { SeedWorldLink } from '@shared/seedWorld'
import { normalizeInviteCode } from '@shared/p2pProtocol'
import { LAUNCHER_SCHEME, readJoinUrl } from '@shared/joinLinks'
import type { JoinLink } from '@shared/joinLinks'

export const SCHEME = LAUNCHER_SCHEME

const MAX_LENGTH = 2048

export type DeepLinkAction =
  | { action: 'open' }
  | ({ action: 'seed-world' } & SeedWorldLink)
  /** `mcworld-launcher://friends` opens the friends screen; `/join?code=` also adds a friend's server. */
  | { action: 'friends'; code: string | null }
  /** Starts the game on one server; null — the link cannot be used. */
  | { action: 'join'; link: JoinLink | null }

export function parseDeepLink(raw: string): DeepLinkAction | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_LENGTH) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== `${SCHEME}:`) return null
  const link = readJoinUrl(url)
  if (link !== undefined) return { action: 'join', link }
  if (url.hostname === 'friends') {
    const code = url.pathname === '/join' ? normalizeInviteCode(url.searchParams.get('code') ?? '') : null
    return { action: 'friends', code }
  }
  if (url.hostname !== 'seed-world') return { action: 'open' }
  const keys = [...url.searchParams.keys()]
  const parsed = seedWorldSchema.safeParse({
    seed: url.searchParams.get('seed'),
    version: url.searchParams.get('version'),
  })
  const valid = !url.username && !url.password && !url.port && !url.hash &&
    (url.pathname === '' || url.pathname === '/') && keys.length === 2 && parsed.success
  return { action: 'seed-world', world: valid ? parsed.data : null }
}

export interface DeepLinkDeps {
  /** True once the app is ready and the container exists. macOS delivers the link that launched the app before that. */
  ready(): boolean
  /** Show, restore if minimised and focus the main window; create it when it does not exist. Never throws. */
  reveal(): void
  /** Queue the server for the window: it joins the way Play does, with the same questions and errors. */
  join?(link: JoinLink | null): void
  /** Queue the validated data for display. Only the renderer's explicit action can launch the game. */
  showSeedWorld?(link: SeedWorldLink): void
  /** Friends servers: open the screen and, with a code, add that friend's server. */
  friends?(code: string | null): void
  /** Only the action is logged, never the URL. */
  log(action: DeepLinkAction['action']): void
}

export function createDeepLinkHandler(deps: DeepLinkDeps): { onUrl(raw: string): void; onReady(): void } {
  let pending: DeepLinkAction | undefined
  const handle = (action: DeepLinkAction): void => {
    deps.log(action.action)
    deps.reveal()
    if (action.action === 'seed-world') deps.showSeedWorld?.({ world: action.world })
    if (action.action === 'join') deps.join?.(action.link)
    if (action.action === 'friends') deps.friends?.(action.code)
  }
  return {
    onUrl(raw) {
      const action = parseDeepLink(raw)
      if (!action) return
      if (deps.ready()) handle(action)
      else if (!pending || action.action !== 'open') pending = action
    },
    /** Call right after the app is ready and the window is open. */
    onReady() {
      if (!pending) return
      const action = pending
      pending = undefined
      handle(action)
    },
  }
}
