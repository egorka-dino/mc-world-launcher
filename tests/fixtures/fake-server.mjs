// Stands in for a Minecraft server JVM: prints the real "Done" line, saves and exits on `stop`.
// Behaviour comes from the working directory's `fake-mode` file: `crash` exits before ready, `hang` ignores `stop`.
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const mode = (() => { try { return readFileSync('fake-mode', 'utf8').trim() } catch { return 'ok' } })()
writeFileSync('fake-args.json', JSON.stringify(process.argv.slice(2)))
console.log('[12:00:00] [ServerMain/INFO]: Environment: Environment[sessionHost=https://sessionserver.mojang.com]')
if (mode === 'crash') {
  console.error('[12:00:00] [main/ERROR]: Failed to start the minecraft server')
  process.exit(1)
}
setTimeout(() => console.log('[12:00:01] [Server thread/INFO]: Done (1.234s)! For help, type "help"'), 100)
createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() !== 'stop' || mode === 'hang') return
  console.log('[12:00:02] [Server thread/INFO]: Stopping server')
  writeFileSync('saved', 'yes')
  setTimeout(() => process.exit(0), 50)
})
setInterval(() => undefined, 1000)
