import { UPDATE_FEED_URL } from '@shared/release'
import { SERVERS_URL } from '@shared/servers'
import { SKINS_SITE } from '@shared/skins'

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
 * The MC World site for sign-in and the wardrobe. Same compile-time switch: only a local test build can point it at a mock
 * or a locally running site, and only on the loopback address.
 */
export function resolveSiteOrigin(env: NodeJS.ProcessEnv): string {
  if (typeof __MCWL_E2E__ !== 'undefined' && __MCWL_E2E__) {
    const value = env['MCWL_SITE_ORIGIN']
    if (value) {
      const url = new URL(value)
      if (url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) return url.origin
    }
  }
  return SKINS_SITE
}

/**
 * Local update test only (same compile-time switch): where the test instance keeps its data and which DevTools port it
 * opens. Both are `undefined` in every other build.
 */
export function e2eOverrides(env: NodeJS.ProcessEnv): { coordinatorUrl?: string; onlyCandidates?: string; userDataDir?: string; debugPort?: string; autoApply?: boolean; quitAfterCheck?: boolean; shotDir?: string; uiShotDir?: string; updatePublicKey?: string; openVia?: string; releasesVia?: string } {
  if (typeof __MCWL_E2E__ === 'undefined' || !__MCWL_E2E__) return {}
  return {
    ...(env['MCWL_E2E_USER_DATA'] ? { userDataDir: env['MCWL_E2E_USER_DATA'] } : {}),
    // Friends servers: another coordinator (e.g. `wrangler dev`) and/or only one ICE candidate type (`srflx` forces the STUN path).
    ...(env['MCWL_E2E_COORDINATOR'] && /^https?:\/\//.test(env['MCWL_E2E_COORDINATOR']) ? { coordinatorUrl: env['MCWL_E2E_COORDINATOR'] } : {}),
    ...(env['MCWL_E2E_ONLY_CANDIDATES'] && /^(host|srflx|prflx)$/.test(env['MCWL_E2E_ONLY_CANDIDATES']) ? { onlyCandidates: env['MCWL_E2E_ONLY_CANDIDATES'] } : {}),
    ...(env['MCWL_E2E_DEBUG_PORT'] ? { debugPort: env['MCWL_E2E_DEBUG_PORT'] } : {}),
    ...(env['MCWL_E2E_UPDATE_PUBLIC_KEY'] ? { updatePublicKey: env['MCWL_E2E_UPDATE_PUBLIC_KEY'] } : {}),
    // Apply a ready update by itself (what the button does) and save window-only captures of every update state.
    ...(env['MCWL_E2E_AUTO_APPLY'] === '1' ? { autoApply: true } : {}),
    ...(env['MCWL_E2E_QUIT_AFTER_CHECK'] === '1' ? { quitAfterCheck: true } : {}),
    ...(env['MCWL_E2E_SHOTS'] ? { shotDir: env['MCWL_E2E_SHOTS'] } : {}),
    // Captures of the name field while typing, plus layout measurements (UI check of the play bar and title bar).
    ...(env['MCWL_E2E_UISHOTS'] ? { uiShotDir: env['MCWL_E2E_UISHOTS'] } : {}),
    // Instead of the system browser, hand URLs to a loopback helper (`<helper>?url=…`) that plays the person in the browser:
    // the wardrobe mock's `/__mock/open`, or a helper that signs in to a locally running site and presses «Разрешить».
    ...(env['MCWL_E2E_OPEN_VIA'] && /^http:\/\/127\.0\.0\.1:\d+\//.test(env['MCWL_E2E_OPEN_VIA']) ? { openVia: env['MCWL_E2E_OPEN_VIA'] } : {}),
    // A loopback stand-in for the files of GitHub releases (`<helper>?url=…`).
    ...(env['MCWL_E2E_RELEASES_VIA'] && /^http:\/\/127\.0\.0\.1:\d+\//.test(env['MCWL_E2E_RELEASES_VIA']) ? { releasesVia: env['MCWL_E2E_RELEASES_VIA'] } : {}),
  }
}
