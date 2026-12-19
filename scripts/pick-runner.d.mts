export const CLOUD: string
export const MAC_LABELS: string[]
export function macAllowed(o: { useMacRunner?: string; eventName?: string; headRepo?: string; repo?: string }): boolean
export function macIsFree(payload: unknown): boolean
export function pickRunner(
  env: { USE_MAC_RUNNER?: string; EVENT_NAME?: string; HEAD_REPO?: string; REPO?: string; RUNNER_CHECK_TOKEN?: string },
  fetchRunners: () => unknown
): string | string[]
