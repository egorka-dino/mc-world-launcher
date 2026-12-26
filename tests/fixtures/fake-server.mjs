// Stands in for a Minecraft server JVM: prints the real "Done" line, answers a few commands the way 26.3 does, saves and exits on `stop`.
// Behaviour comes from the working directory's `fake-mode` file: `crash` exits before ready (and prints `fake-log` first), `hang` ignores `stop`, `paper` writes the log
// like Paper, `silent` never answers. Started as `paper.jar`, it takes its mode from `fake-paper` and changes the world as Paper does, so that
// Vanilla could not read it: `half` crashes in the middle of that, `mute` has no plugins. `join <name>` and `leave <name>` play a player; `chat <text>` is said by Steve; after `hush` it answers no more.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'

const paper = process.argv.includes('paper.jar')
const mode = (() => { try { return readFileSync(paper ? 'fake-paper' : 'fake-mode', 'utf8').trim() } catch { return paper ? 'paper' : 'ok' } })()
if (existsSync('world/level.dat')) {
  const world = readFileSync('world/level.dat', 'utf8')
  if (!paper && world.startsWith('paper:')) {
    console.error('[12:00:00] [main/ERROR]: this world was changed by Paper')
    process.exit(1)
  }
  if (paper && !world.startsWith('paper:')) {
    writeFileSync('world/level.dat', `paper:${world}`)
    writeFileSync('bukkit.yml', 'made: by paper')
    if (mode === 'half') process.exit(1)
    if (existsSync('world/rules.dat')) renameSync('world/rules.dat', 'world/region/rules.dat')
  }
}
writeFileSync('fake-args.json', JSON.stringify(process.argv.slice(2)))
console.log('[12:00:00] [ServerMain/INFO]: Environment: Environment[sessionHost=https://sessionserver.mojang.com]')
if (mode === 'crash') {
  if (existsSync('fake-log')) console.log(readFileSync('fake-log', 'utf8'))
  console.error('[12:00:00] [main/ERROR]: Failed to start the minecraft server')
  process.exit(1)
}
const say = (text) => console.log(paper || mode === 'paper' ? `[12:00:01 INFO]: ${text}` : `[12:00:01] [Server thread/INFO]: ${text}`)
const system = (text) => say(paper || mode === 'paper' ? `System chat: ${text}` : text)
setTimeout(() => say('Done (1.234s)! For help, type "help"'), 100)

let hushed = false
const players = new Set()
/** As the real server: the list is read once, kept in memory and written after every change. */
const ops = (() => { try { return JSON.parse(readFileSync('ops.json', 'utf8')) } catch { return [] } })()
const known = new Set((() => { try { return JSON.parse(readFileSync('usercache.json', 'utf8')).map((e) => e.name) } catch { return [] } })())
/** A nickname the server has never seen is looked up at Mojang and gets the UUID of an account. */
const uuidOf = (name) => {
  if (!known.has(name)) return '3de32cbf-7c2a-4b1d-b4e5-b2b5f33e971d'
  const h = createHash('md5').update(`OfflinePlayer:${name}`).digest()
  h[6] = (h[6] & 0x0f) | 0x30; h[8] = (h[8] & 0x3f) | 0x80
  return h.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}
function changeOperator(name, on) {
  const at = ops.findIndex((e) => e.uuid === uuidOf(name))
  if ((at >= 0) === on) { system(`Nothing changed. The player is ${on ? 'already' : 'not'} an operator`); return false }
  if (on) ops.push({ uuid: uuidOf(name), name, level: 4, bypassesPlayerLimit: false }); else ops.splice(at, 1)
  writeFileSync('ops.json', JSON.stringify(ops))
  system(on ? `Made ${name} a server operator` : `Made ${name} no longer a server operator`)
  return true
}
const storage = new Map()
/** Returns whether the command worked, or null when it was not a command at all. */
function perform(command) {
  const as = /^execute (?:as|at) (\w+) run (.*)$/.exec(command)
  if (as) return players.has(as[1]) ? perform(as[2]) : null
  const rights = /^(op|deop) (\w+)$/.exec(command)
  if (rights) return changeOperator(rights[2], rights[1] === 'op')
  if (command.startsWith('give ')) {
    const [, target] = command.split(' ')
    if (players.has(target)) { system(`Gave 1 [Diamond] to ${target}`); return true }
    system('No player was found'); return false
  }
  if (command.startsWith('summon ')) { system('Summoned new Zombie'); return true }
  system('Unknown or incomplete command, see below for error'); return null
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const text = line.trim()
  appendFileSync('fake-commands.txt', `${text}\n`)
  if (text === 'stop') {
    if (mode === 'hang') return
    say('Stopping server')
    writeFileSync('saved', 'yes')
    setTimeout(() => process.exit(0), 50)
    return
  }
  if (text === 'hush') hushed = true
  if (mode === 'silent' || hushed) return
  const [word, ...rest] = text.split(' ')
  if (word === 'join') { players.add(rest[0]); known.add(rest[0]); return system(`${rest[0]} joined the game`) }
  if (word === 'leave') { players.delete(rest[0]); return system(`${rest[0]} left the game`) }
  if (word === 'chat') return say(`<Steve> ${rest.join(' ')}`)
  if (word === 'op' || word === 'deop') return changeOperator(rest[0], word === 'op')
  if (word === 'list') return system(`There are ${players.size} of a max of 8 players online: ${[...players].join(', ')}`)
  if (word === 'mcwmob' && mode === 'mute') return say('Unknown or incomplete command, see below for error')
  if (word === 'mcwmob') return say(`mcwmob ${players.has(rest[1]) ? 'ok' : 'offline'}`)
  if (text.startsWith('bettermob validate ')) return say(`${rest[1]} - 40 lines, 0 problems`)
  const stored = /^execute store success storage mcwl:result (\w+) byte 1 run (.*)$/.exec(text)
  if (stored) {
    const worked = perform(stored[2])
    if (worked !== null) storage.set(stored[1], worked ? '1b' : '0b')
    return
  }
  const asked = /^data get storage mcwl:result (\w+)$/.exec(text)
  if (asked) return system(storage.has(asked[1]) ? `Storage mcwl:result has the following contents: ${storage.get(asked[1])}` : `Found no elements matching ${asked[1]}`)
  const report = /^function (\w+):report \{probe:"(\w+)"\}$/.exec(text)
  if (report) return storage.set(`${report[1]}:report`, `{probe: "${report[2]}", status: "ready", cursor: 0, total: 5, zeroResults: 0}`)
  const read = /^data get storage (\w+:report)$/.exec(text)
  if (read) return system(`Storage ${read[1]} has the following contents: ${storage.get(read[1]) ?? '{}'}`)
})
setInterval(() => undefined, 1000)
