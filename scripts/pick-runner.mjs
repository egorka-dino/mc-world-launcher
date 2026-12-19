// Picks `runs-on` for the macOS jobs: the owner's Mac when it is online and idle, else the cloud (docs/self-hosted-runner.md).
// Every doubt (variable off, fork PR, no token, API error, odd response, Mac busy) means the cloud, so nothing waits in a queue.
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const CLOUD = 'macos-latest'
export const MAC_LABELS = ['self-hosted', 'my-mac']
const MAC_LABEL = 'my-mac'

/** Whether this event may use the Mac at all: the variable is on, and a pull request comes from this same repository. */
export function macAllowed({ useMacRunner, eventName, headRepo, repo }) {
  if (useMacRunner !== 'true') return false
  if (eventName === 'pull_request' || eventName === 'pull_request_target') return Boolean(repo) && headRepo === repo
  return true
}

/** `payload` is the parsed `GET /repos/{repo}/actions/runners` body. True when a my-mac runner is online and not busy. */
export function macIsFree(payload) {
  const runners = payload && typeof payload === 'object' ? payload.runners : undefined
  if (!Array.isArray(runners)) return false
  return runners.some(
    (r) =>
      r &&
      r.status === 'online' &&
      r.busy === false &&
      Array.isArray(r.labels) &&
      r.labels.some((l) => l && l.name === MAC_LABEL)
  )
}

/** Returns the runs-on value (an array of labels or the cloud label). `fetchRunners` returns the parsed API body and may throw. */
export function pickRunner(env, fetchRunners) {
  const allowed = macAllowed({ useMacRunner: env.USE_MAC_RUNNER, eventName: env.EVENT_NAME, headRepo: env.HEAD_REPO, repo: env.REPO })
  if (!allowed || !env.RUNNER_CHECK_TOKEN) return CLOUD
  try {
    return macIsFree(fetchRunners()) ? MAC_LABELS : CLOUD
  } catch {
    return CLOUD
  }
}

function fetchRunnersWithGh(env) {
  const out = execFileSync('gh', ['api', `repos/${env.REPO}/actions/runners?per_page=100`], {
    env: { ...process.env, GH_TOKEN: env.RUNNER_CHECK_TOKEN },
    encoding: 'utf8',
    timeout: 20_000,
    stdio: ['ignore', 'pipe', 'ignore']
  })
  return JSON.parse(out)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env
  const runsOn = pickRunner(env, () => fetchRunnersWithGh(env))
  const json = JSON.stringify(runsOn)
  console.log(`runs-on: ${json}`)
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `runs-on=${json}\n`)
}
