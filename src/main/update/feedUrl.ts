import { UPDATE_FEED_URL } from '@shared/release'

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
