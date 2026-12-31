import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function compileWindowsPlaytime(output) {
  const framework = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const source = fileURLToPath(new URL('../src/adapters/playtime/watch.cs', import.meta.url))
  mkdirSync(dirname(output), { recursive: true })
  execFileSync(join(framework, 'csc.exe'), [
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
    '/reference:System.Management.dll', '/reference:System.Web.Extensions.dll',
    '/out:' + output, source,
  ], { stdio: 'pipe', windowsHide: true })
}
