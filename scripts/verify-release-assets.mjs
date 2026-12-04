#!/usr/bin/env node
// Release gate for the files electron-builder produced (docs/RELEASE-SECURITY.md): every file named in latest-mac.yml exists next to it
// with exactly the announced size and SHA-512, the feed has the expected version, and the zip the updater consumes is listed.
//   node scripts/verify-release-assets.mjs <dist-folder> <version>
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WINDOWS_INSTALLER } from './sign-update-manifest.mjs'

export const ZIP_NAME = 'MC-World-Launcher-mac-universal.zip'
export const DMG_NAME = 'MC-World-Launcher-mac-universal.dmg'

/** The few fields of electron-builder's latest-mac.yml this gate needs (the file is machine-written and flat). */
export function parseLatestMac(text) {
  const version = /^version:\s*(\S+)\s*$/m.exec(text)?.[1]
  const files = []
  let current
  for (const line of text.split('\n')) {
    const m = /^\s*-\s+url:\s*(\S+)\s*$/.exec(line)
    if (m) files.push((current = { url: m[1] }))
    else if (current && /^\s+sha512:/.test(line) && !/^sha512:/.test(line)) current.sha512 = line.split(':')[1].trim()
    else if (current && /^\s+size:/.test(line)) current.size = Number(line.split(':')[1].trim())
    else if (/^\S/.test(line)) current = undefined
  }
  return { version, files }
}

/** Returns a list of problems; empty means the folder is consistent. */
export function verifyAssets(dist, version, windows = false) {
  const feedName = windows ? 'latest.yml' : 'latest-mac.yml'
  const updateName = windows ? WINDOWS_INSTALLER : ZIP_NAME
  const problems = []
  for (const f of [updateName, feedName, ...(windows ? [] : [DMG_NAME])]) if (!existsSync(join(dist, f))) problems.push(`missing ${f}`)
  if (problems.length) return problems
  const feed = parseLatestMac(readFileSync(join(dist, feedName), 'utf8'))
  if (feed.version !== version) problems.push(`${feedName} version ${feed.version} is not ${version}`)
  if (!feed.files.some((f) => f.url === updateName)) problems.push(`${feedName} does not list ${updateName}`)
  for (const f of feed.files) {
    const name = basename(f.url)
    if (name !== f.url) problems.push(`${f.url}: a feed entry must be a plain file name`)
    const path = join(dist, name)
    if (!existsSync(path)) {
      problems.push(`${feedName} names ${name}, which does not exist`)
      continue
    }
    if (statSync(path).size !== f.size) problems.push(`${name}: size ${statSync(path).size} differs from the announced ${f.size}`)
    if (createHash('sha512').update(readFileSync(path)).digest('base64') !== f.sha512) problems.push(`${name}: SHA-512 differs from the announced one`)
  }
  return problems
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [dist, version, platform] = process.argv.slice(2)
  if (!dist || !version) {
    console.error('usage: verify-release-assets.mjs <dist-folder> <version> [--windows]')
    process.exit(2)
  }
  const problems = verifyAssets(resolve(dist), version, platform === '--windows')
  for (const p of problems) console.error(`::error::${p}`)
  if (problems.length) process.exit(1)
  console.log(`release assets are consistent for ${version}`)
}
