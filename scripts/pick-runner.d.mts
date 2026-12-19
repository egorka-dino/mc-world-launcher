export const CLOUD: string
export const MAC_LABELS: string[]
export function macAllowed(o: { useMacRunner?: string | undefined; eventName?: string | undefined; headRepo?: string | undefined; repo?: string | undefined }): boolean
export function macIsFree(payload: unknown): boolean
export function pickRunner(
  env: { USE_MAC_RUNNER?: string | undefined; EVENT_NAME?: string | undefined; HEAD_REPO?: string | undefined; REPO?: string | undefined; RUNNER_CHECK_TOKEN?: string | undefined },
  fetchRunners: () => unknown
): string | string[]
