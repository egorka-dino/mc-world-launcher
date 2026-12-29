#!/usr/bin/env node
// End-to-end check of the experimental friends servers on one computer: three real launcher instances (a host and two guests,
// each with its own data folder), the deployed coordinator, Chromium WebRTC between them and a real Minecraft server.
// Two scripted Minecraft clients (status ping + login) go through the two guests at the same time.
//
//   pnpm exec electron-vite build --mode e2e
//   node scripts/p2p-e2e.mjs [--version 26.3] [--type paper|vanilla|fabric] [--only srflx] [--keep]
//   node scripts/p2p-e2e.mjs --type fabric --version 26.4 --mods [--shots <folder>]
//
// `--mods` puts Xaero's Minimap on the Fabric server and starts real Minecraft clients: a friend without any mods, a friend with another
// version of Fabric API in `mods/`, and the host, whose game is refused first and then gets the mods from the banner.
// `--only srflx` makes every launcher offer only its STUN (public) candidates, so the path must go through the NAT.
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const version = opt('version', '26.3')
const type = opt('type', 'paper')
const only = opt('only', '')
const keep = args.includes('--keep')
// Also start real Minecraft clients: the host plays on its own server and both guests join through their launchers.
const clients = args.includes('--clients')
const withMods = args.includes('--mods')
const shots = opt('shots', '')
if (withMods && type !== 'fabric') throw new Error('--mods needs --type fabric')
const realGame = join(homedir(), 'Library/Application Support/MC World Launcher/game')
const electron = resolve('node_modules/.bin/electron')
const main = resolve('out/main/index.js')
if (!existsSync(main)) throw new Error('build first: pnpm exec electron-vite build --mode e2e')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// --- launcher instances driven over the DevTools protocol -------------------------------------------------------------
const instances = []
async function launch(name, port) {
  const userData = mkdtempSync(join(tmpdir(), `mcwl-e2e-${name}-`))
  // Reuse the Java runtimes this Mac already has, so the test does not download them three times.
  const runtimes = join(homedir(), 'Library/Application Support/MC World Launcher/runtimes')
  if (existsSync(runtimes)) cpSync(runtimes, join(userData, 'runtimes'), { recursive: true, verbatimSymlinks: true })
  const env = { ...process.env, MCWL_E2E_USER_DATA: userData, MCWL_E2E_DEBUG_PORT: String(port), ...(only ? { MCWL_E2E_ONLY_CANDIDATES: only } : {}) }
  const child = spawn(electron, [main], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', () => undefined)
  child.stderr.on('data', () => undefined)
  const inst = { name, port, userData, child }
  instances.push(inst)
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => null)
    const page = list?.find((p) => p.type === 'page' && p.url.includes('index.html'))
    if (!page) continue
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let id = 0
    const waiting = new Map()
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id) }
    }
    inst.eval = async (expr) => {
      const myId = ++id
      ws.send(JSON.stringify({ id: myId, method: 'Runtime.evaluate', params: { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true } }))
      const msg = await new Promise((r) => waiting.set(myId, r))
      if (msg.result?.exceptionDetails) throw new Error(`${name}: ${JSON.stringify(msg.result.exceptionDetails).slice(0, 400)}`)
      return msg.result?.result?.value
    }
    inst.shot = async (file) => {
      if (!shots) return
      const myId = ++id
      ws.send(JSON.stringify({ id: myId, method: 'Page.captureScreenshot', params: { format: 'png' } }))
      const msg = await new Promise((r) => waiting.set(myId, r))
      mkdirSync(shots, { recursive: true })
      if (msg.result?.data) writeFileSync(join(shots, file), Buffer.from(msg.result.data, 'base64'))
    }
    // wait for the bridge
    for (let k = 0; k < 40 && !(await inst.eval('return !!window.launcher?.friends')); k++) await sleep(250)
    return inst
  }
  throw new Error(`${name}: no DevTools page`)
}

const call = async (inst, expr) => {
  const r = await inst.eval(`return await window.launcher.${expr}`)
  if (!r?.ok) throw new Error(`${inst.name}: ${expr} → ${JSON.stringify(r?.error)}`)
  return r.value
}

// --- a minimal Minecraft client ---------------------------------------------------------------------------------------
const varInt = (v) => { const o = []; v >>>= 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; o.push(b) } while (v); return o }
const str = (s) => { const b = [...Buffer.from(s, 'utf8')]; return [...varInt(b.length), ...b] }
const pkt = (id, body) => { const inner = [...varInt(id), ...body]; return Buffer.from([...varInt(inner.length), ...inner]) }
const handshake = (protocol, port, next) => pkt(0, [...varInt(protocol), ...str('127.0.0.1'), (port >> 8) & 255, port & 255, ...varInt(next)])
function readVar(buf, at) { let v = 0; for (let i = 0; i < 5; i++) { if (at + i >= buf.length) return null; const b = buf[at + i]; v |= (b & 0x7f) << (7 * i); if (!(b & 0x80)) return [v, at + i + 1] } return null }
function firstPacket(port, payload, timeoutMs = 15000) {
  return new Promise((resolveP, reject) => {
    const s = createConnection({ host: '127.0.0.1', port })
    let buf = Buffer.alloc(0)
    const t = setTimeout(() => { s.destroy(); reject(new Error('timeout')) }, timeoutMs)
    s.on('connect', () => s.write(payload))
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d])
      const len = readVar(buf, 0)
      if (!len || len[1] + len[0] > buf.length) return
      const body = buf.subarray(len[1], len[1] + len[0])
      const id = readVar(body, 0)
      clearTimeout(t)
      resolveP({ id: id[0], body: body.subarray(id[1]), socket: s })
    })
    s.on('close', () => { clearTimeout(t); reject(new Error('closed by the other side')) })
    s.on('error', (e) => { clearTimeout(t); reject(e) })
  })
}
async function statusPing(port) {
  const r = await firstPacket(port, Buffer.concat([handshake(767, port, 1), pkt(0, [])]))
  r.socket.destroy()
  const len = readVar(r.body, 0)
  return JSON.parse(r.body.subarray(len[1], len[1] + len[0]).toString('utf8'))
}
async function login(port, protocol, name) {
  const r = await firstPacket(port, Buffer.concat([handshake(protocol, port, 2), pkt(0, [...str(name), ...new Array(16).fill(0)])]))
  return r // 0x03 Set Compression or 0x02 Login Success: the server accepted the login start
}

// --- the mods of the server in real games ------------------------------------------------------------------------------
const gameLog = (inst) => { try { return readFileSync(join(inst.userData, 'game', 'logs', 'latest.log'), 'utf8') } catch { return '' } }
async function until(what, ms, check) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) { const value = await check(); if (value) return value }
  throw new Error(`waited too long: ${what}`)
}
/** What the previous game wrote must not be taken for the next one. */
const forgetLog = (inst) => rmSync(join(inst.userData, 'game', 'logs', 'latest.log'), { force: true })
/** The mods of the running game, as Fabric Loader lists them. */
const loaded = (inst) => gameLog(inst).split('\n').flatMap((line) => /^\s+- (xaerominimap|fabric-api|customskinloader|custom-skin-loader) (\S+)/.exec(line)?.slice(1, 3).join(' ') ?? [])
async function stopGame(inst) {
  await call(inst, 'game.stop()')
  await until(`${inst.name} stops the game`, 40_000, async () => !['running', 'launching', 'stopping'].includes((await call(inst, 'game.state()')).kind))
}
async function playWithMods([host, g1, g2], id, code, names, own) {
  // `0.169.5` of Fabric API: the server has a later one.
  const mods = join(g2.userData, 'game', 'mods'), old = 'fabric-api-0.169.5+26.4.1.jar'
  mkdirSync(mods, { recursive: true })
  const bytes = Buffer.from(await (await fetch(`https://cdn.modrinth.com/data/P7dR8mSH/versions/tqkeSlzt/${encodeURIComponent(old)}`)).arrayBuffer())
  writeFileSync(join(mods, old), bytes)
  const joins = async (name) => (await call(host, `friends.serverLog(${id})`)).filter((l) => l.includes(`${name} joined the game`)).length
  const states = new Map()
  let watching = true
  const watch = (async () => {
    for (; watching; await sleep(60)) for (const g of [g1, g2]) {
      const { mods: now } = (await call(g, 'friends.state()')).friends[0], seen = states.get(g.name) ?? []
      states.set(g.name, seen)
      if (now && seen.at(-1)?.state !== now.state) { seen.push(now); if (shots) await g.shot(`${g.name}-${now.state}.png`) }
    }
  })()
  for (const g of [g1, g2]) await g.eval(`[...document.querySelectorAll('nav button, nav a')].find((b) => /Друзья/.test(b.textContent + b.ariaLabel))?.click()`)
  const t0 = Date.now()
  await Promise.all([g1, g2].map((g) => call(g, `friends.play(${JSON.stringify(code)})`)))
  await until('both friends join', 240_000, async () => (await joins(names.guest1)) && (await joins(names.guest2)))
  watching = false
  await watch
  await sleep(4000)
  for (const g of [g1, g2]) step(`${g.name} is on the server`, {
    seconds: Math.round((Date.now() - t0) / 1000), states: states.get(g.name), loaded: loaded(g), refused: /unknown remote registry/.test(gameLog(g)), folder: readdirSync(join(g.userData, 'game', 'mods')),
  })
  if (!readFileSync(join(mods, old)).equals(bytes)) throw new Error('the own mod of the player was changed')
  await Promise.all([g1, g2].map(stopGame))

  // The same friend plays alone: nothing of the server is in that game.
  await call(g1, `settings.update({ selectedVersion: ${JSON.stringify(version)} })`)
  forgetLog(g1)
  await sleep(1000)
  await until('the check of the version', 60_000, async () => (await call(g1, 'game.state()')).kind === 'idle')
  await call(g1, 'game.primary()')
  await until('a game without a server', 120_000, () => /Sound engine started/.test(gameLog(g1)))
  const alone = loaded(g1)
  step('guest1 plays alone', { loaded: alone })
  if (alone.some((mod) => mod.startsWith('xaero'))) throw new Error('the mods of the server got into another game')
  await stopGame(g1)

  // The host has no list: the refusal and the banner. First a game in Russian with Fabric API alone, then one without any mods.
  const refusal = async (what) => {
    forgetLog(host)
    await call(host, `friends.playOwn(${id})`)
    const refused = await until('the refusal', 90_000, async () => { const s = await call(host, 'missingMods.state()'); return s?.status === 'ready' && s })
    step(`the host is refused ${what}`, { refused, joined: await joins(names.host), said: gameLog(host).split('\n').filter((l) => /disconnected with reason/.test(l)) })
  }
  const hostMods = join(host.userData, 'game', 'mods'), options = join(host.userData, 'game', 'options.txt')
  mkdirSync(hostMods, { recursive: true })
  writeFileSync(join(hostMods, old), bytes)
  writeFileSync(options, `${readFileSync(options, 'utf8')}lang:ru_ru\n`)
  await refusal('with Fabric API, in Russian')
  await stopGame(host)
  await call(host, 'missingMods.dismiss()')
  rmSync(join(hostMods, old))
  await refusal('without mods')
  await host.shot('host-refused.png')
  await call(host, 'missingMods.install()')
  step('the host installed the mods', { state: await call(host, 'missingMods.state()') })
  await host.shot('host-installed.png')
  await stopGame(host)
  forgetLog(host)
  const before = await joins(names.host)
  await call(host, `friends.playOwn(${id})`)
  await until('the host joins', 180_000, async () => (await joins(names.host)) > before)
  await sleep(4000)
  step('the host is on the server', { loaded: loaded(host), refused: /unknown remote registry/.test(gameLog(host)), running: (await own()).status })
  await stopGame(host)
}

// --- the run ----------------------------------------------------------------------------------------------------------
const report = { version, type, only: only || 'all', steps: [] }
const step = (name, data) => { report.steps.push({ name, ...data }); log(name, JSON.stringify(data)) }
try {
  const [host, g1, g2] = await Promise.all([launch('host', 9341), launch('guest1', 9342), launch('guest2', 9343)])
  step('launchers up', {})
  const names = { host: 'HostE2E', guest1: 'GuestOne', guest2: 'GuestTwo' }
  for (const inst of [host, g1, g2]) {
    await call(inst, `session.setNickname(${JSON.stringify(names[inst.name])})`)
  }
  await call(host, `friends.create('E2E', ${JSON.stringify({ version, type, gameMode: 'creative', difficulty: 'peaceful', pvp: false, maxPlayers: 8 })}, true)`)
  const own = async () => (await call(host, 'friends.state()')).servers[0]
  const id = JSON.stringify((await own()).id)
  if (withMods) {
    await call(host, `friends.addonChange(${id}, { action: 'install', project: '1bokaNcj' })`)
    step('mods on the server', { files: readdirSync(join(host.userData, 'servers', JSON.parse(id), 'mods')) })
  }
  await call(host, `friends.start(${id})`)
  let code = null
  const startT = Date.now()
  for (;;) {
    const s = await own()
    if (s.status === 'error') throw new Error(`server failed: ${JSON.stringify(s.error)}`)
    if (s.status === 'running' && s.online) { code = s.code; break }
    if (Date.now() - startT > 10 * 60_000) throw new Error('server did not start in 10 minutes')
    await sleep(2000)
  }
  step('host server running and online', { code, seconds: Math.round((Date.now() - startT) / 1000) })
  if (type !== 'fabric') {
    const paperLine = (await call(host, `friends.serverLog(${id})`)).find((l) => /Loading Paper|running Paper version/.test(l))
    step('server software', { line: paperLine ?? null })
    if ((type === 'paper') !== !!paperLine) throw new Error(`asked for ${type}, but the server log says otherwise`)
  } else {
    const fabricLine = (await call(host, `friends.serverLog(${id})`)).find((l) => /Fabric Loader/i.test(l))
    step('server runs Fabric', { line: fabricLine ?? null })
    if (!fabricLine) throw new Error('the server log does not mention Fabric Loader')
  }

  const connectT = Date.now()
  const ports = await Promise.all([g1, g2].map(async (g) => {
    await call(g, `friends.add(${JSON.stringify(code)})`)
    return call(g, `friends.connect(${JSON.stringify(code)})`)
  }))
  step('both guests connected', { ports, ms: Date.now() - connectT })

  const statuses = await Promise.all(ports.map(statusPing))
  step('status ping through both guests', { versions: statuses.map((s) => s.version), motd: statuses.map((s) => s.description?.text ?? s.description) })
  const protocol = statuses[0].version.protocol

  const logins = await Promise.all([login(ports[0], protocol, names.guest1), login(ports[1], protocol, names.guest2)])
  const describeLogin = (l) => l.id === 0 ? `disconnect: ${l.body.subarray(readVar(l.body, 0)[1]).toString('utf8')}` : `0x${l.id.toString(16)}`
  step('two simultaneous logins', { packets: logins.map(describeLogin) })
  if (logins.some((l) => l.id === 0)) throw new Error('a login was refused by the server')

  const spoof = await login(ports[0], protocol, names.host).then(() => 'accepted', (e) => `refused (${e.message})`)
  step('login under the host name through guest1', { result: spoof })
  if (spoof === 'accepted') throw new Error('impersonation was not refused')

  for (const l of logins) l.socket.destroy()

  const hs = await own()
  const gs = await Promise.all([g1, g2].map((g) => call(g, 'friends.state()')))
  step('selected candidate pairs', {
    host: hs.peers.map((p) => ({ nickname: p.nickname, state: p.state, path: p.path })),
    guests: gs.map((s) => s.friends[0].connection.path),
  })
  for (const inst of [host, g1, g2]) {
    const p2p = join(inst.userData, 'logs', 'p2p.jsonl')
    if (existsSync(p2p)) step(`p2p.jsonl ${inst.name}`, { lines: readFileSync(p2p, 'utf8').trim().split('\n').map((x) => JSON.parse(x)) })
  }
  if (clients || withMods) {
    // Each instance gets an APFS clone of this Mac's installed game (instant, copy-on-write): nothing is downloaded twice
    // and the real game folder is never touched.
    for (const inst of [host, g1, g2]) {
      const gameDir = join(inst.userData, 'game')
      mkdirSync(gameDir, { recursive: true })
      for (const sub of ['assets', 'libraries', 'versions']) {
        await new Promise((r, j) => spawn('cp', ['-c', '-R', join(realGame, sub), join(gameDir, sub)], { stdio: 'ignore' }).on('exit', (c) => (c === 0 ? r() : j(new Error(`cp ${sub}: ${c}`)))))
      }
      // Silent test clients: all sound and music off, no pause when the window loses focus.
      writeFileSync(join(gameDir, 'options.txt'), ['soundCategory_master:0.0', 'soundCategory_music:0.0', 'pauseOnLostFocus:false', 'onboardAccessibility:false', 'tutorialStep:none'].join('\n') + '\n')
      await call(inst, `settings.update(${JSON.stringify({ gameDir, memoryMb: 2048 })})`)
    }
    step('game folders cloned', {})
  }
  if (withMods) await playWithMods([host, g1, g2], id, code, names, own)
  if (clients) {
    await call(host, `friends.playOwn(${id})`)
    await call(g1, `friends.play(${JSON.stringify(code)})`)
    await call(g2, `friends.play(${JSON.stringify(code)})`)
    const want = Object.values(names)
    const t0 = Date.now()
    let joined = []
    while (Date.now() - t0 < 6 * 60_000) {
      const lines = await call(host, `friends.serverLog(${id})`)
      joined = want.filter((n) => lines.some((l) => l.includes(`${n} joined the game`)))
      if (joined.length === want.length) break
      await sleep(3000)
    }
    step('real Minecraft clients joined', { joined, seconds: Math.round((Date.now() - t0) / 1000) })
    if (process.env.MCWL_E2E_SCREENSHOT) {
      await sleep(8000)
      await new Promise((r) => spawn('screencapture', ['-x', process.env.MCWL_E2E_SCREENSHOT], { stdio: 'ignore' }).on('exit', r))
    }
    const finalPeers = (await own()).peers
    step('peers while playing', { peers: finalPeers.map((p) => ({ nickname: p.nickname, state: p.state, path: p.path })) })
    for (const inst of [host, g1, g2]) await call(inst, 'game.stop()').catch(() => undefined)
    if (joined.length !== want.length) throw new Error('not every client joined')
  }
  // The coordinator knows only the nickname the host had when the room was made: the new one is guarded by the host's launcher.
  // The host gets the rights back on joining under it, which nobody does here.
  const ops = () => JSON.parse(readFileSync(join(host.userData, 'servers', JSON.parse(id), 'ops.json'), 'utf8')).map((e) => e.name)
  const opsBefore = ops()
  // After a real game the launcher has closed the connection.
  const again = await call(g2, `friends.connect(${JSON.stringify(code)})`)
  await call(host, `session.setNickname(${JSON.stringify(names.guest2)})`)
  for (let i = 0; i < 20 && ops().length; i++) await sleep(500)
  const taken = await login(again, protocol, names.guest2).then(describeLogin, (e) => `closed (${e.message})`)
  step('the host took the nickname of guest2', { opsBefore, opsAfter: ops(), guest2: taken })
  if (opsBefore.join() !== names.host || ops().length) throw new Error('ops.json does not follow the nickname of the host')
  if (!taken.startsWith('disconnect: {"text":"Это ник хозяина')) throw new Error('a friend was not refused under the nickname of the host')

  await call(host, `friends.stop(${id})`)
  step('server stopped', { status: (await own()).status })
  report.ok = true
} catch (e) {
  report.ok = false
  report.error = String(e)
  log('FAILED', e)
  for (const inst of instances) {
    const f = join(inst.userData, 'logs', 'launcher.log')
    if (existsSync(f)) console.log(`--- ${inst.name} launcher.log (tail)\n${readFileSync(f, 'utf8').split('\n').slice(-40).join('\n')}`)
  }
} finally {
  if (clients || withMods) await Promise.all(instances.map((inst) => Promise.race([call(inst, 'game.stop()').catch(() => undefined), sleep(5000)])))
  for (const inst of instances) inst.child.kill()
  await sleep(1000)
  if (!keep) for (const inst of instances) rmSync(inst.userData, { recursive: true, force: true })
  console.log(JSON.stringify(report, null, 2))
  process.exit(report.ok ? 0 : 1)
}
