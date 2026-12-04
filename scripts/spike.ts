/**
 * S01 feasibility spike (docs/SPIKE.md). Standalone Node script, no Electron.
 *
 *   pnpm spike -- [--root=<dir>] [--version=1.21.1] [--nickname=SpikeDev] [--memory=2048]
 *                 [--cancel-after=<seconds>] [--no-launch] [--java=<path>] [--timeout=180] [--hold=2]
 *
 * Downloads Minecraft + Mojang's Java runtime into the app data dir layout of ARCHITECTURE §7
 * (default root: ~/Library/Application Support/MC World Launcher), then starts the real game with an
 * offline session and waits for the sound engine to come up. Nothing is written into the repo.
 */
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readdir, stat, access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { MinecraftFolder, Version, launch, createMinecraftProcessWatcher, getPlatform } from '@xmcl/core'
import type { ResolvedVersion } from '@xmcl/core'
import {
  ProgressTrackerMultiple,
  createDefaultNodeInstallRuntime,
  createJavaRuntimeInstallWorkflow,
  diagnoseInstallation,
  executeInstallManifest,
  executeInstallWorkflow,
  fetchJavaRuntimeManifest,
  getVersionList,
  resolveAssetMetadataInstallManifest,
  resolveAssetObjectInstallFiles,
  resolveLibraryInstallFiles,
  resolveMinecraftJarInstallFile,
  resolveMinecraftVersionJsonInstallFile,
} from '@xmcl/installer'
import type { InstallEvent, InstallFile, InstallManifest } from '@xmcl/installer'

const MANIFEST_V2 = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'

const args = new Map<string, string>()
for (const a of process.argv.slice(2)) {
  if (!a.startsWith('--')) continue
  const [k, v] = a.slice(2).split('=')
  if (k) args.set(k, v ?? 'true')
}
const root = args.get('root') ?? join(homedir(), 'Library', 'Application Support', 'MC World Launcher')
const versionId = args.get('version') ?? '1.21.1'
const nickname = args.get('nickname') ?? 'SpikeDev'
const maxMemory = Number(args.get('memory') ?? 2048)
const cancelAfter = args.has('cancel-after') ? Number(args.get('cancel-after')) : undefined
const startTimeoutS = Number(args.get('timeout') ?? 180)
const noLaunch = args.has('no-launch')
const holdSeconds = Number(args.get('hold') ?? 2) // how long the game keeps running after the success marker
const gameDir = join(root, 'game')
const runtimesDir = join(root, 'runtimes')

const t0 = Date.now()
const log = (msg: string): void => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${msg}`)
const mb = (n: number): string => (n / 1024 / 1024).toFixed(1) + ' MB'

/** Offline UUID exactly as vanilla: UUID v3 (MD5) of "OfflinePlayer:<name>". */
function offlineUuid(name: string): string {
  const h = createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest()
  h[6] = (h[6]! & 0x0f) | 0x30
  h[8] = (h[8]! & 0x3f) | 0x80
  const x = h.toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}

async function dirSize(dir: string): Promise<number> {
  let total = 0
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) total += await dirSize(p)
    else if (e.isFile()) total += (await stat(p).catch(() => undefined))?.size ?? 0
  }
  return total
}

/** Runs install stages with one AbortSignal and a once-per-second progress line fed by the XMCL trackers. */
class Installer {
  readonly trackers: ProgressTrackerMultiple[] = []
  files = 0
  constructor(readonly signal: AbortSignal) {}

  get bytes(): number {
    return this.trackers.reduce((s, t) => s + t.progress, 0)
  }
  /** Files that have a download tracker (XMCL creates one per file it actually downloads) and how many finished. */
  get fileTrackers(): { created: number; done: number } {
    const all = this.trackers.flatMap((t) => t.trackers)
    return { created: all.length, done: all.filter((t) => t.done).length }
  }
  get total(): number {
    return this.trackers.reduce((s, t) => s + t.total, 0)
  }

  private runtime() {
    const tracker = new ProgressTrackerMultiple()
    this.trackers.push(tracker)
    return createDefaultNodeInstallRuntime({ signal: this.signal, tracker })
  }

  private onEvent = (e: InstallEvent): void => {
    if (e.type === 'task-start') log(`  task start: ${e.task.id} (${e.task.type})`)
    else if (e.type === 'task-end') log(`  task end:   ${e.task.id} in ${e.duration} ms${e.error ? ' ERROR ' + String(e.error) : ''}`)
    else if (e.type === 'file-retry') log(`  retry #${e.attempt} pending=${e.pending} ${String(e.error ?? '')}`)
  }

  async manifest(plan: InstallManifest): Promise<void> {
    for (const t of plan.tasks) if (t.type === 'files') this.files += t.files.length
    await executeInstallManifest(plan, this.runtime(), { signal: this.signal, onEvent: this.onEvent, attempts: 3 })
  }

  async files_(id: string, files: InstallFile[]): Promise<void> {
    await this.manifest({ schemaVersion: 1, tasks: [{ id, type: 'files', files }] })
  }

  async workflow<T>(wf: Parameters<typeof executeInstallWorkflow<T>>[0]): Promise<T> {
    return executeInstallWorkflow(wf, this.runtime(), { signal: this.signal, onEvent: this.onEvent, attempts: 3 })
  }
}

let progressTimer: ReturnType<typeof setInterval>

async function main(): Promise<void> {
  log(`root=${root}`)
  log(`platform=${JSON.stringify(getPlatform())} node=${process.version}`)
  const ac = new AbortController()
  const ins = new Installer(ac.signal)
  if (cancelAfter !== undefined) {
    setTimeout(() => {
      log(`--cancel-after=${cancelAfter}: aborting install (downloaded so far ${mb(ins.bytes)})`)
      ac.abort()
    }, cancelAfter * 1000)
  }
  progressTimer = setInterval(() => log(`  progress ${mb(ins.bytes)} / ${mb(ins.total)} (${((ins.bytes / (ins.total || 1)) * 100).toFixed(0)}%)`), 1000)

  // 1. version manifest (v2 carries sha1; getVersionList defaults to v1 which does not)
  const list = await getVersionList({ remote: MANIFEST_V2 })
  const entry = list.versions.find((v) => v.id === versionId)
  if (!entry) throw new Error(`version ${versionId} not in manifest`)
  const raw = (await (await fetch(MANIFEST_V2)).json()) as { versions: { id: string; url: string; sha1: string }[] }
  const rawEntry = raw.versions.find((v) => v.id === versionId)
  log(`manifest: ${list.versions.length} versions, latest release ${list.latest.release}`)
  log(`${versionId}: url=${entry.url} sha1=${rawEntry?.sha1} (getVersionList typed fields: ${Object.keys(entry).join(',')})`)

  const folder = MinecraftFolder.from(gameDir)
  const before = await dirSize(root)
  const tStart = Date.now()

  // 2. install: version json -> asset index -> jar + libraries + assets (A§6.3)
  await ins.files_('version-json', [resolveMinecraftVersionJsonInstallFile(entry, folder)])
  let resolved: ResolvedVersion = await Version.parse(folder, versionId)
  log(`resolved: mainClass=${resolved.mainClass} java=${JSON.stringify(resolved.javaVersion)} assets=${resolved.assets}`)
  await ins.manifest(resolveAssetMetadataInstallManifest(resolved, folder, { useHashForAssetsIndex: true }))
  resolved = await Version.parse(folder, versionId)
  const jar = resolveMinecraftJarInstallFile(resolved)
  const libs = resolveLibraryInstallFiles(resolved.libraries, folder)
  const assets = await resolveAssetObjectInstallFiles(resolved, folder, { useHashForAssetsIndex: true })
  const all = [...(jar ? [jar] : []), ...libs, ...assets]
  log(`game files to ensure: jar=${jar ? 1 : 0} libraries=${libs.length} assets=${assets.length}`)
  await ins.files_('game-files', all)

  // 3. Java runtime from Mojang
  const component = resolved.javaVersion.component
  const rtManifest = await fetchJavaRuntimeManifest({ target: component })
  const entries = Object.values(rtManifest.files)
  log(`java runtime ${component} ${rtManifest.version.name}: ${entries.length} entries`)
  const rtDir = join(runtimesDir, component)
  await ins.workflow(createJavaRuntimeInstallWorkflow({ target: await runtimeTarget(component), destination: rtDir }))
  clearInterval(progressTimer)
  const dlSeconds = (Date.now() - tStart) / 1000
  const after = await dirSize(root)
  log(`install finished in ${dlSeconds.toFixed(1)} s; tracker bytes=${mb(ins.bytes)} (${ins.bytes} B), disk growth=${mb(after - before)} (${after - before} B), files scheduled=${ins.files}, per-file trackers=${JSON.stringify(ins.fileTrackers)}`)

  // 4. diagnose
  const issue = await diagnoseInstallation(await Version.parse(folder, versionId))
  log(`diagnoseInstallation: ${issue === undefined ? 'undefined (clean)' : JSON.stringify(issue).slice(0, 400)}`)
  if (issue) throw new Error('diagnose reported issues')

  // Java probe
  const javaPath = args.get('java') ?? (await findJava(rtDir))
  log(`java executable: ${javaPath}`)
  const probe = await run(javaPath, ['-XshowSettings:properties', '-version'])
  const prop = (k: string): string => new RegExp(`^\\s*${k.replace(/\./g, '\\.')} = (.*)$`, 'm').exec(probe)?.[1] ?? '?'
  log(`java.version=${prop('java.version')} os.arch=${prop('os.arch')} java.vendor=${prop('java.vendor')}`)

  if (noLaunch) return
  await startGame(javaPath, versionId)
}

async function runtimeTarget(component: string) {
  // createJavaRuntimeInstallWorkflow wants the JavaRuntimeTarget (manifest url + sha1) for this platform.
  const res = await fetch('https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json')
  const all = (await res.json()) as Record<string, Record<string, unknown[]>>
  const p = getPlatform()
  const key = p.name === 'osx' ? (p.arch === 'arm64' ? 'mac-os-arm64' : 'mac-os') : p.name === 'windows' ? 'windows-x64' : 'linux'
  const target = all[key]?.[component]?.[0]
  log(`runtime platform key=${key} component=${component} target=${JSON.stringify(target)?.slice(0, 200)}`)
  if (!target) throw new Error(`no runtime ${component} for ${key}`)
  return target as Parameters<typeof createJavaRuntimeInstallWorkflow>[0]['target']
}

async function findJava(rtDir: string): Promise<string> {
  const candidates = [
    join(rtDir, 'jre.bundle', 'Contents', 'Home', 'bin', 'java'),
    join(rtDir, 'bin', 'java'),
    join(rtDir, process.platform === 'darwin' ? 'mac-os-arm64' : '', component0(rtDir), 'jre.bundle', 'Contents', 'Home', 'bin', 'java'),
  ]
  for (const c of candidates) if (await access(c).then(() => true, () => false)) return c
  throw new Error(`no java under ${rtDir}; looked at ${candidates.join(', ')}`)
}
const component0 = (d: string): string => d.split('/').pop() ?? ''

function run(cmd: string, argv: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv)
    let out = ''
    p.stdout.on('data', (d: Buffer) => (out += d.toString()))
    p.stderr.on('data', (d: Buffer) => (out += d.toString()))
    p.on('error', reject)
    p.on('close', () => resolve(out))
  })
}

async function startGame(javaPath: string, version: string): Promise<void> {
  const uuid = offlineUuid(nickname)
  const token = 'offline-placeholder-token'
  log(`launching ${version} as ${nickname} uuid=${uuid} accessToken: <redacted len=${token.length}> userType=legacy memory=${maxMemory}`)
  const tLaunch = Date.now()
  const proc = await launch({
    gamePath: gameDir,
    resourcePath: gameDir,
    version,
    javaPath,
    minMemory: Math.min(1024, maxMemory),
    maxMemory,
    gameProfile: { name: nickname, id: uuid },
    accessToken: token,
    userType: 'legacy',
    launcherName: 'mc-world-launcher',
    launcherBrand: 'MC World',
    extraExecOption: { detached: false },
  })
  log(`spawned pid=${proc.pid}`)
  const watcher = createMinecraftProcessWatcher(proc)
  watcher.on('error', (e: unknown) => log(`watcher error: ${String(e)}`))

  let started = false
  let lines = 0
  const onLine = (stream: string) => (line: string): void => {
    lines++
    const shown = line.replace(token, '<redacted>')
    if (lines <= 40 || /Sound engine started|ERROR|Exception|Setting user/.test(line)) log(`  [${stream}] ${shown}`)
    if (!started && line.includes('Sound engine started')) {
      started = true
      log(`SUCCESS marker "Sound engine started" after ${((Date.now() - tLaunch) / 1000).toFixed(1)} s`)
      setTimeout(() => {
        log('sending SIGTERM')
        proc.kill('SIGTERM')
      }, holdSeconds * 1000)
    }
  }
  if (proc.stdout) createInterface({ input: proc.stdout }).on('line', onLine('stdout'))
  if (proc.stderr) createInterface({ input: proc.stderr }).on('line', onLine('stderr'))

  const timer = setTimeout(() => {
    if (!started) {
      log(`FAIL: no "Sound engine started" within ${startTimeoutS} s, killing`)
      proc.kill('SIGKILL')
    }
  }, startTimeoutS * 1000)

  const [code, signal] = await new Promise<[number | null, string | null]>((resolve) => proc.on('exit', (c, s) => resolve([c, s])))
  clearTimeout(timer)
  log(`game exited code=${String(code)} signal=${String(signal)} lines=${lines}`)
  if (!started) process.exitCode = 1
}

main()
  .catch((e: unknown) => {
    if (cancelAfter !== undefined && e instanceof Error && e.name === 'AbortError') {
      log(`install aborted as requested by --cancel-after (${e.name}); partial files stay on disk`)
      return
    }
    log(`FAILED: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
    process.exitCode = 1
  })
  .finally(() => {
    clearInterval(progressTimer)
  })
