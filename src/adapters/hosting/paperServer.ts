import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LauncherError } from '@shared/errors'
import { MOBS_VERSION } from '@shared/friends'
import { readJar } from './jarInfo'
import type { JarInfo } from './jarInfo'
import { MCW_MOB_PACK } from './mcwMobPack'
import { isHeld, patiently } from './ownServerFiles'
import { download, hashFile } from './serverJars'

/**
 * Paper: for each version one build pinned by SHA-256, always from the channel STABLE of https://fill.papermc.io/v3/projects/paper. With
 * mobs there are also three plugins pinned by SHA-512, the same files the MC-World site puts on its servers. Nothing else is ever installed,
 * and every file is checked again before each start. BetterModel and BetterMob are free (MIT) and come from their pages on Modrinth, MCW Mob
 * Pack is ours and lies in the launcher.
 */
export const PAPER_JAR = 'paper.jar'
/** The keys are `PAPER_VERSIONS` of src/shared/friends.ts. 26.4 and 26.4.1 have only ALPHA and BETA builds (looked at on 2026-12-26). */
export const PAPER_PINS: Readonly<Record<string, { url: string; sha256: string; size: number }>> = {
  '26.3': {
    url: 'https://fill-data.papermc.io/v1/objects/4f241ca112ac83c862ef6ccb06fa9b6f89a2e65a3ca20d0d3e0ab90815683a80/paper-26.3-278.jar',
    sha256: '4f241ca112ac83c862ef6ccb06fa9b6f89a2e65a3ca20d0d3e0ab90815683a80', size: 55_330_203,
  },
  '1.21.1': {
    url: 'https://fill-data.papermc.io/v1/objects/39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9/paper-1.21.1-133.jar',
    sha256: '39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9', size: 49_394_394,
  },
}
export const PLUGINS = 'plugins'
export const MOB_PLUGINS = [
  {
    id: 'bettermodel', project: '4h8rX3rt', versionId: '54WJaYJ9', title: 'BetterModel', family: /^bettermodel[-_.].*\.jar$/i, file: 'bettermodel-3.7.0-paper.jar', size: 3_318_695,
    url: 'https://cdn.modrinth.com/data/4h8rX3rt/versions/54WJaYJ9/bettermodel-3.7.0-paper.jar',
    sha512: '1415f359d04374543203e636524270777402af92f43dfb1ac6d24767f4a6118122e8a12d6c45b8503bc9f046405498d384f09d7d6459da2f55f0ea75c9271c43',
  },
  {
    id: 'bettermob', project: 'Ub5HeGCV', versionId: 'HGq3NKgT', title: 'BetterMob', family: /^bettermob[-_.].*\.jar$/i, file: 'bettermob-1.3.0.jar', size: 745_157,
    url: 'https://cdn.modrinth.com/data/Ub5HeGCV/versions/HGq3NKgT/bettermob-1.3.0.jar',
    sha512: '5f4f211e6259236528aea294390f8357f5eb8af6f1f0d5f4222762a2f69c307357721b6a354e496b0c29673d421a9a6a867e02d10a1a2e8f1418fa799eb9d070',
  },
  {
    id: 'mcwmobpack', project: null, versionId: null, title: 'MCW Mob Pack', family: /^mcw-?mob-?pack[-_.].*\.jar$/i, file: `mcw-mob-pack-${MCW_MOB_PACK.version}.jar`, size: MCW_MOB_PACK.bytes, url: null, sha512: MCW_MOB_PACK.sha512,
  },
] as const
type MobPlugin = (typeof MOB_PLUGINS)[number]

/** Which of the pinned plugins this JAR is, in any version and under any name. The file name counts only when the inside says nothing. */
export const mobPluginOf = (name: string, info: JarInfo | null): MobPlugin | undefined =>
  MOB_PLUGINS.find((plugin) => (info ? info.ids.includes(plugin.id) : plugin.family.test(name)))

const STATS = 'enabled: false\nserverUuid: "00000000-0000-0000-0000-000000000000"\nlogFailedRequests: false\n'
const isFile = async (path: string) => (await lstat(path).catch(() => null))?.isFile() === true
const isFolder = async (path: string) => (await lstat(path).catch(() => null))?.isDirectory() === true

/** A file that is not ours gives its place up but stays beside it: the server does not load `*.disabled`. */
async function putAside(path: string): Promise<void> {
  if (!(await isFile(path))) return
  for (let n = 1; ; n++) {
    const free = `${path}${n === 1 ? '' : `.${n}`}.disabled`
    if (!(await lstat(free).catch(() => null))) return rename(path, free)
  }
}

/** Takes back only what `ensurePaperServer` has put, known by its content. What Paper itself has made stays: Vanilla does not look at it. `keep` — it was there before. */
export async function removeOurPaper(dir: string, keep: (name: string) => boolean): Promise<void> {
  const jar = await hashFile(join(dir, PAPER_JAR), 'sha256')
  if (!keep(PAPER_JAR) && Object.values(PAPER_PINS).some(({ sha256 }) => sha256 === jar)) await rm(join(dir, PAPER_JAR))
  const plugins = join(dir, PLUGINS), bStats = join(plugins, 'bStats'), stats = join(bStats, 'config.yml')
  // The folder was there, and nobody has written down what was inside.
  if ((keep(PLUGINS) && !keep(`${PLUGINS}/`)) || !(await isFolder(plugins))) return
  for (const { file, sha512 } of MOB_PLUGINS) if (!keep(`${PLUGINS}/${file}`) && (await hashFile(join(plugins, file), 'sha512')) === sha512) await rm(join(plugins, file))
  if (!keep(`${PLUGINS}/bStats`)) {
    if ((await isFolder(bStats)) && (await readFile(stats, 'utf8').catch(() => null)) === STATS) await rm(stats)
    // Only empty folders go.
    await rmdir(bStats).catch(() => undefined)
  }
  if (!keep(PLUGINS)) await rmdir(plugins).catch(() => undefined)
}

/** The other builds and versions that `putAside` has renamed since `before` get their names back. */
export async function putBack(dir: string, before: string[], keep: (name: string) => boolean): Promise<void> {
  for (const name of before) {
    if ((name !== PAPER_JAR && !(name.startsWith(`${PLUGINS}/`) && name.endsWith('.jar'))) || (await lstat(join(dir, name)).catch(() => null))) continue
    for (let n = 1; ; n++) {
      const aside = `${name}${n === 1 ? '' : `.${n}`}.disabled`
      if (keep(aside)) continue
      if (await isFile(join(dir, aside))) await rename(join(dir, aside), join(dir, name))
      break
    }
  }
}

/** Another copy of the plugin: another version, or the same one under another name. */
async function isRival(plugins: string, name: string, plugin: MobPlugin): Promise<boolean> {
  if (!/\.jar$/i.test(name) || !(await isFile(join(plugins, name)))) return false
  const bytes = await readFile(join(plugins, name))
  if (name === plugin.file && createHash('sha512').update(bytes).digest('hex') === plugin.sha512) return false
  return name === plugin.file || mobPluginOf(name, readJar(bytes, 'plugin')) === plugin
}

/** `mobs` — with the plugins; without them the server is a plain Paper. `running` — it works now, and Windows does not let its open files go: they are put aside at the start. */
export async function ensurePaperServer(dir: string, versionId: string, mobs: boolean, onProgress: (fraction: number) => void, signal: AbortSignal, fetchImpl: typeof fetch, running = false): Promise<string> {
  const paper = PAPER_PINS[versionId]
  if (!paper || (mobs && versionId !== MOBS_VERSION)) throw new LauncherError('INVALID_INPUT', { details: `no pinned Paper${mobs ? ' with mobs' : ''} for ${versionId}` })
  const plugins = join(dir, PLUGINS), wanted = mobs ? MOB_PLUGINS : []
  await mkdir(plugins, { recursive: true })
  const total = paper.size + wanted.reduce((sum, p) => sum + p.size, 0)
  if ((await hashFile(join(dir, PAPER_JAR), 'sha256')) !== paper.sha256) await putAside(join(dir, PAPER_JAR))
  await download(paper.url, join(dir, PAPER_JAR), { algo: 'sha256', hash: paper.sha256, size: paper.size }, (done) => onProgress(done / total), signal, fetchImpl)
  let before = paper.size
  for (const plugin of wanted) {
    // Two versions of one plugin stop the server: another one makes room for the pinned one.
    for (const name of await readdir(plugins)) if (await isRival(plugins, name, plugin)) {
      await patiently(running ? 0 : 5000, () => putAside(join(plugins, name))).catch((e: unknown) => { if (!running || !isHeld(e)) throw e })
    }
    const path = join(plugins, plugin.file)
    if (plugin.url) await download(plugin.url, path, { algo: 'sha512', hash: plugin.sha512, size: plugin.size }, (done) => onProgress((before + done) / total), signal, fetchImpl)
    else if ((await hashFile(path, 'sha512')) !== plugin.sha512) {
      const bytes = Buffer.from(MCW_MOB_PACK.base64, 'base64')
      if (createHash('sha512').update(bytes).digest('hex') !== plugin.sha512) throw new LauncherError('CHECKSUM_MISMATCH', { details: plugin.file })
      await writeFile(`${path}.part`, bytes)
      await rename(`${path}.part`, path)
    }
    before += plugin.size
  }
  // The plugins and Paper would send anonymous statistics about this computer; a child's home server has no reason to.
  await mkdir(join(plugins, 'bStats'), { recursive: true })
  await writeFile(join(plugins, 'bStats', 'config.yml'), STATS, { flag: 'wx' }).catch((e: unknown) => { if ((e as { code?: string }).code !== 'EEXIST') throw e })
  return PAPER_JAR
}
