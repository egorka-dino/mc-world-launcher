import { UPDATE_FEED_URL } from '@shared/release'
import { SERVERS_URL } from '@shared/servers'

/**
 * Compile-time switch, set only by `electron-vite build --mode e2e` (the local update test, docs/ARCHITECTURE.md). In every
 * other build it is `false` and the branch below, with the variable name, is removed from the bundle; a packaged release
 * cannot be pointed at another feed by an environment variable.
 */
declare const __MCWL_E2E__: boolean

export function resolveFeedUrl(env: NodeJS.ProcessEnv): string {
  if (typeof __MCWL_E2E__ !== 'undefined' && __MCWL_E2E__) return env['MCWL_UPDATE_FEED_URL'] || UPDATE_FEED_URL
  return UPDATE_FEED_URL
}

/** The MC-World server list. Same compile-time switch: only a local test build can point it at a mock list. */
export function resolveServersUrl(env: NodeJS.ProcessEnv): string {
  if (typeof __MCWL_E2E__ !== 'undefined' && __MCWL_E2E__) return env['MCWL_SERVERS_URL'] || SERVERS_URL
  return SERVERS_URL
}

/**
 * Local update test only (same compile-time switch): where the test instance keeps its data and which DevTools port it
 * opens. Both are `undefined` in every other build.
 */
export function e2eOverrides(env: NodeJS.ProcessEnv): { userDataDir?: string; debugPort?: string; autoApply?: boolean; quitAfterCheck?: boolean; shotDir?: string; uiShotDir?: string; updatePublicKey?: string } {
  if (typeof __MCWL_E2E__ === 'undefined' || !__MCWL_E2E__) return {}
  return {
    ...(env['MCWL_E2E_USER_DATA'] ? { userDataDir: env['MCWL_E2E_USER_DATA'] } : {}),
    ...(env['MCWL_E2E_DEBUG_PORT'] ? { debugPort: env['MCWL_E2E_DEBUG_PORT'] } : {}),
    ...(env['MCWL_E2E_UPDATE_PUBLIC_KEY'] ? { updatePublicKey: env['MCWL_E2E_UPDATE_PUBLIC_KEY'] } : {}),
    // Apply a ready update by itself (what the button does) and save window-only captures of every update state.
    ...(env['MCWL_E2E_AUTO_APPLY'] === '1' ? { autoApply: true } : {}),
    ...(env['MCWL_E2E_QUIT_AFTER_CHECK'] === '1' ? { quitAfterCheck: true } : {}),
    ...(env['MCWL_E2E_SHOTS'] ? { shotDir: env['MCWL_E2E_SHOTS'] } : {}),
    // Captures of the name field while typing, plus layout measurements (UI check of the play bar and title bar).
    ...(env['MCWL_E2E_UISHOTS'] ? { uiShotDir: env['MCWL_E2E_UISHOTS'] } : {}),
  }
}
