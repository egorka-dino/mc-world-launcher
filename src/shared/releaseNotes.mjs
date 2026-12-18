// Keep the changelog to version headings and one player-facing change per bullet.
export function parseReleaseNotes(source) {
  const entries = []
  const versions = new Set()
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('# ')) continue
    const match = /^## ((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(line)
    if (match) {
      const version = match[1]
      if (versions.has(version)) throw new Error(`Duplicate changelog version ${version}`)
      versions.add(version)
      entries.push({ version, changes: [] })
      continue
    }
    const entry = entries.at(-1)
    if (!entry || !line.startsWith('- ')) throw new Error(`Invalid changelog line: ${line}`)
    entry.changes.push(line.slice(2))
  }
  if (!entries.length || entries.some(({ changes }) => !changes.length)) {
    throw new Error('Every changelog version must have at least one change')
  }
  return entries
}
