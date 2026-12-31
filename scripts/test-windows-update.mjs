// Upgrades a packaged --mode e2e fixture to the production installer on a disposable Windows runner.
import { execFile, spawn } from 'node:child_process'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { buildManifest, signText, WINDOWS_INSTALLER, WINDOWS_MANIFEST_FILE } from './sign-update-manifest.mjs'

const exec = promisify(execFile)
const [oldDir, newDir] = process.argv.slice(2).map((dir) => resolve(dir))
if (process.platform !== 'win32' || process.env['GITHUB_ACTIONS'] !== 'true' || !oldDir || !newDir) {
  throw new Error('test-windows-update requires a disposable Windows Actions runner and two build directories')
}
const oldVersion = '0.2.3'
const { version: newVersion } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const scratch = await mkdtemp(join(tmpdir(), 'mcwl-update-'))
// The Start menu relaunch can inherit Explorer's environment. Use the same userData with or without the test overrides.
const userData = join(process.env['APPDATA'], 'MC World Launcher')
const log = join(userData, 'logs', 'launcher.log')
const marker = join(userData, 'windows-update', 'attempt.json')
const nextInstaller = join(newDir, WINDOWS_INSTALLER)
const feed = await readFile(join(newDir, 'latest.yml'))
const manifest = buildManifest(nextInstaller, newVersion, WINDOWS_INSTALLER)
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' })
const wrongHash = JSON.stringify({ ...JSON.parse(manifest), sha256: '0'.repeat(64) })
let mode = 'bad signature'
let downloads = 0
const feedServer = createServer((req, res) => {
  const text = mode === 'bad hash' ? wrongHash : manifest
  switch (req.url) {
    case '/latest.yml': res.end(feed); break
    case `/${WINDOWS_MANIFEST_FILE}`: res.end(text); break
    case `/${WINDOWS_MANIFEST_FILE}.sig`: res.end(mode === 'bad signature' ? Buffer.alloc(64).toString('base64') : signText(text, keyPem)); break
    case `/${WINDOWS_INSTALLER}`: {
      downloads++
      const stream = createReadStream(nextInstaller)
      res.on('close', () => stream.destroy())
      stream.on('error', () => res.destroy())
      stream.pipe(res)
      break
    }
    default: res.writeHead(404).end()
  }
})
feedServer.listen(0, '127.0.0.1')
await once(feedServer, 'listening')
const env = {
  ...process.env,
  MCWL_UPDATE_FEED_URL: `http://127.0.0.1:${feedServer.address().port}`,
  MCWL_E2E_UPDATE_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
}
const quitAfterCheck = { MCWL_E2E_QUIT_AFTER_CHECK: '1' }
const logText = () => readFile(log, 'utf8').catch(() => '')
const entries = async (since) => (await logText()).slice(since).split('\n').slice(0, -1).filter(Boolean).map((line) => JSON.parse(line))

async function waitFor(description, check, timeout = 120_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const result = await check()
    if (result) return result
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

async function logEvent(since, msg, predicate = () => true) {
  const result = await waitFor(msg, async () => (await entries(since)).find((entry) => entry.msg === msg && predicate(entry.data)))
  console.log(JSON.stringify(result))
}

const children = []
const powerShell = join(process.env['SystemRoot'], 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
function start(file, args = [], overrides = {}) {
  const child = spawn(file, args, { env: { ...env, ...overrides }, windowsHide: true, stdio: 'ignore' })
  child.on('error', (e) => console.error(`Could not start ${file}: ${e.message}`))
  children.push(child)
  return child
}

async function stopFixture(child) {
  const exited = once(child, 'exit')
  child.kill()
  await exited
}

try {
  await exec(join(oldDir, WINDOWS_INSTALLER), ['/S', '/currentuser'], { timeout: 120_000, windowsHide: true })
  const { stdout } = await exec('reg.exe', ['query', 'HKCU\\Software\\65c7ffed-a0cc-5c3a-b6d9-f6cad732a529', '/v', 'InstallLocation', '/reg:64'])
  const installDir = /^\s*InstallLocation\s+REG_SZ\s+(.+)$/mi.exec(stdout)?.[1]?.trim()
  if (!installDir) throw new Error('No per-user NSIS registration was created')
  const launcher = join(installDir, 'MC World Launcher.exe')
  console.log(`NSIS registered a per-user installation at ${installDir}`)

  for (const [invalid, message, error, expectedDownloads] of [
    ['bad signature', 'update refused: the signed manifest is missing or invalid', 'signature is invalid', 0],
    ['bad hash', 'update download failed', 'SHA-256 mismatch', 1],
  ]) {
    mode = invalid
    const since = (await logText()).length
    const exited = once(start(launcher, [], quitAfterCheck), 'exit')
    await logEvent(since, 'launcher starting', (data) => data.version === oldVersion)
    await logEvent(since, message, (data) => data.error.includes(error))
    await exited
    if (downloads !== expectedDownloads) throw new Error(`Unexpected installer requests after ${invalid}`)
    if (await access(marker).then(() => true, () => false)) throw new Error(`An installer was handed over after ${invalid}`)
  }

  // An actual JVM outside the install directory must survive the launcher's update.
  const javaSource = join(scratch, 'KeepRunning.java')
  const javaReady = join(scratch, 'java.ready')
  await writeFile(javaSource, 'class KeepRunning { public static void main(String[] args) throws Exception { java.nio.file.Files.createFile(java.nio.file.Path.of(args[0])); Thread.sleep(300000); } }')
  const playtimeId = randomUUID()
  const gameDir = join(scratch, 'game')
  const java = start('java.exe', [`-Dmcworld.playtime.id=${playtimeId}`, javaSource, javaReady, '--gameDir', gameDir])
  await waitFor('the Java fixture', () => access(javaReady).then(() => true, () => false), 20_000)
  // Use the production observer script against the real JVM. It runs from the data directory, outside the installed app.
  const journals = join(userData, 'playtime-sessions')
  await mkdir(journals, { recursive: true })
  const journal = join(journals, playtimeId + '.json')
  const initial = Date.now()
  await writeFile(join(userData, 'playtime.json'), JSON.stringify({ schema: 1, sessions: [
    { id: playtimeId, version: '26.3', intervals: [{ start: initial, end: initial }] },
  ] }))
  await writeFile(join(userData, 'running-game.json'), JSON.stringify({
    pid: java.pid, gameDir, javaPath: 'java.exe', versionId: '26.3', processStart: '', startedAt: initial, playtimeId,
  }))
  const observerScript = await readFile(new URL('../src/adapters/playtime/watch.ps1', import.meta.url), 'utf8')
  const args = Buffer.from(JSON.stringify([java.pid, playtimeId, journal, 5000, 15000, 250]), 'utf8').toString('base64')
  const prelude = `$settings = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${args}')))\n`
  const observer = start(powerShell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(prelude + observerScript, 'utf16le').toString('base64')])
  const observerExit = once(observer, 'exit')
  const endTime = async () => {
    const data = await readFile(journal, 'utf8').then(JSON.parse).catch(() => [])
    return data.at(-1)?.end ?? 0
  }
  const firstEnd = await waitFor('the first background playtime checkpoint', endTime, 25_000)


  mode = 'valid'
  const since = (await logText()).length
  const exited = once(start(launcher, [], quitAfterCheck), 'exit')
  await logEvent(since, 'launcher starting', (data) => data.version === oldVersion)
  await logEvent(since, 'update downloaded and verified', (data) => data.version === newVersion)
  await exited
  await logEvent(since, 'update handed over to the installer', (data) => data.version === newVersion && data.relaunch === false)
  const version = async () => (await exec(powerShell, ['-NoProfile', '-NonInteractive', '-Command', '(Get-Item -LiteralPath $env:MCWL_TEST_EXE).VersionInfo.ProductVersion'],
    { env: { ...process.env, MCWL_TEST_EXE: launcher }, windowsHide: true })).stdout.trim()
  await waitFor('NSIS to install the new executable', async () => [newVersion, `${newVersion}.0`].includes(await version().catch(() => '')))
  // NSIS's registry write comes after all app resources were extracted.
  await waitFor('NSIS to finish', async () => {
    const { stdout } = await exec('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\65c7ffed-a0cc-5c3a-b6d9-f6cad732a529', '/v', 'DisplayVersion', '/reg:64']).catch(() => ({ stdout: '' }))
    return stdout.includes(newVersion)
  })
  console.log(`NSIS replaced the installed executable with ${await version()}`)
  const updated = start(launcher)
  await logEvent(since, 'launcher starting', (data) => data.version === newVersion)
  await logEvent(since, 'Windows update started successfully', (data) => data.version === newVersion)
  await logEvent(since, 'took over a running game from the previous launcher run', (data) => data.pid === java.pid)
  if (java.exitCode !== null || java.signalCode !== null) throw new Error('The Java process did not survive the update')
  console.log(`Java fixture PID ${java.pid} survived the Windows update and next launch`)
  await stopFixture(updated)

  // Neither the JVM nor its live observer may hold the installation directory open.
  const updatedAt = Math.max(firstEnd, await endTime())
  const afterUpdate = await waitFor('the background checkpoint after update', async () => {
    const value = await endTime()
    return value > updatedAt && value
  }, 25_000)
  const uninstaller = join(installDir, 'Uninstall MC World Launcher.exe')
  await exec(uninstaller, ['/S', '/currentuser'], { timeout: 120_000, windowsHide: true })
  await waitFor('NSIS to remove the launcher executable', () => access(launcher).then(() => false, () => true))
  await waitFor('the background checkpoint after uninstall', async () => (await endTime()) > afterUpdate, 25_000)
  if (java.exitCode !== null || java.signalCode !== null || observer.exitCode !== null) {
    throw new Error('Java or the observer stopped during uninstall')
  }


  // The explicit "restart and update" path must start the new version without a separate user launch.
  await exec(join(oldDir, WINDOWS_INSTALLER), ['/S', '/currentuser'], { timeout: 120_000, windowsHide: true })
  const restartSince = (await logText()).length
  start(launcher, [], { MCWL_E2E_AUTO_APPLY: '1' })
  await logEvent(restartSince, 'launcher starting', (data) => data.version === oldVersion)
  await logEvent(restartSince, 'update handed over to the installer', (data) => data.version === newVersion && data.relaunch === true)
  await logEvent(restartSince, 'launcher starting', (data) => data.version === newVersion)
  await logEvent(restartSince, 'Windows update started successfully', (data) => data.version === newVersion)
  if (java.exitCode !== null || java.signalCode !== null) throw new Error('The Java process did not survive the update restart')
  await stopFixture(java)
  const observerStopped = await Promise.race([observerExit.then(() => true), sleep(12_000, false, { ref: false })])
  if (!observerStopped) throw new Error('The playtime observer did not exit with the Java fixture')
} finally {
  console.log(await logText())
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill()
  feedServer.close()
  feedServer.closeAllConnections()
}
