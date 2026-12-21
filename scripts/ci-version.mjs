// The version stamped into CI test builds (pull request artifacts), so a tester can tell them from a release in the launcher:
//   0.18.1 + PR 40 + commit 2196c91… → 0.18.2-pr40.g2196c91
// The patch is bumped, so the build counts as newer than the release it starts from (the updater never "updates" it back to
// that release) and older than any next release, 0.18.2 included (the updater moves it there). Builds outside a pull request
// get `ci` instead of `pr<N>`. The `g` keeps a commit that starts with digits a valid semver identifier. Releases never use this.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function ciVersion(version, pr, sha) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!m) throw new Error(`package.json version ${version} is not a plain release version`)
  const short = String(sha ?? '').toLowerCase().slice(0, 7)
  if (!/^[0-9a-f]{7}$/.test(short)) throw new Error(`commit ${sha} is not a hex SHA`)
  const tag = /^\d+$/.test(String(pr ?? '')) ? `pr${pr}` : 'ci'
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}-${tag}.g${short}`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  console.log(ciVersion(version, process.env.PR_NUMBER, process.env.COMMIT_SHA))
}
