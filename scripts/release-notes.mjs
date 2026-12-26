import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseReleaseNotes } from "../src/shared/releaseNotes.mjs"

export function readReleaseNotes(path, version) {
  // Prerelease builds use the notes of their intended stable release.
  const stable = version.split('-')[0]
  const entries = parseReleaseNotes(readFileSync(path, 'utf8'))
  const [major, minor, patch] = stable.split('.').map(Number)
  // The owner opted out of notes for 1.0.0. All other releases still require a changelog entry.
  if (stable !== '1.0.0' && !entries.some((entry) => entry.version === stable)) throw new Error(`No changes for ${stable} in ${path}`)
  return entries.filter(({ version }) => {
    const [a, b, c] = version.split('.').map(Number)
    return (a - major || b - minor || c - patch) <= 0
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [, , path, version, historyPath] = process.argv
  const history = readReleaseNotes(path, version)
  const entry = history.find(({ version: v }) => v === version.split('-')[0])
  const json = JSON.stringify(history)
  if (Buffer.byteLength(json) > 256 * 1024) throw new Error('Release notes exceed the launcher download limit')
  if (historyPath) writeFileSync(historyPath, json)
  process.stdout.write(entry?.changes.map((change) => `- ${change}\n`).join('') ?? '')
}
