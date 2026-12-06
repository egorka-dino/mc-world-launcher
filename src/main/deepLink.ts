import { seedWorldSchema } from '@shared/seedWorld'
import type { SeedWorldLink } from '@shared/seedWorld'

export const SCHEME = 'mcworld-launcher'

const MAX_LENGTH = 2048

export type DeepLinkAction = { action: 'open' } | ({ action: 'seed-world' } & SeedWorldLink)

export function parseDeepLink(raw: string): DeepLinkAction | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_LENGTH) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== `${SCHEME}:`) return null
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
  /** Queue the validated data for display. Only the renderer's explicit action can launch the game. */
  showSeedWorld?(link: SeedWorldLink): void
  /** Only the action is logged, never the URL. */
  log(action: DeepLinkAction['action']): void
}

export function createDeepLinkHandler(deps: DeepLinkDeps): { onUrl(raw: string): void; onReady(): void } {
  let pending: DeepLinkAction | undefined
  const handle = (action: DeepLinkAction): void => {
    deps.log(action.action)
    deps.reveal()
    if (action.action === 'seed-world') deps.showSeedWorld?.({ world: action.world })
  }
  return {
    onUrl(raw) {
      const action = parseDeepLink(raw)
      if (!action) return
      if (deps.ready()) handle(action)
      else if (!pending || action.action === 'seed-world') pending = action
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
