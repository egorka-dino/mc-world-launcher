import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** One verified copy per helper build, outside the installed bundle and the launcher's data directory. */
export function windowsObserverExecutable(source) {
  const binary = readFileSync(source)
  const hash = createHash('sha256').update(binary).digest('hex')
  const dir = join(tmpdir(), 'mcwl-playtime')
  const executable = join(dir, hash + '.exe')
  mkdirSync(dir, { recursive: true })
  try {
    writeFileSync(executable, binary, { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST' || !readFileSync(executable).equals(binary)) throw error
  }
  return executable
}
