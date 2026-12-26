import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LauncherError } from '@shared/errors'
import { PAPER_VERSION } from '@shared/friends'
import { MCW_MOB_PACK } from './mcwMobPack'
import { download, hashFile } from './serverJars'

/**
 * The server with mobs: one build of Paper pinned by SHA-256 and three plugins pinned by SHA-512, the same files the MC-World site puts
 * on its servers. Nothing else is ever installed, and every file is checked again before each start. BetterModel and BetterMob are free
 * (MIT) and come from their pages on Modrinth, MCW Mob Pack is ours and lies in the launcher.
 */
export const PAPER_JAR = 'paper.jar'
const PAPER = {
  url: 'https://fill-data.papermc.io/v1/objects/4f241ca112ac83c862ef6ccb06fa9b6f89a2e65a3ca20d0d3e0ab90815683a80/paper-26.3-278.jar',
  sha256: '4f241ca112ac83c862ef6ccb06fa9b6f89a2e65a3ca20d0d3e0ab90815683a80', size: 55_330_203,
}
export const MOB_PLUGINS = [
  {
    family: /^bettermodel[-_.].*\.jar$/i, file: 'bettermodel-3.7.0-paper.jar', size: 3_318_695,
    url: 'https://cdn.modrinth.com/data/4h8rX3rt/versions/54WJaYJ9/bettermodel-3.7.0-paper.jar',
    sha512: '1415f359d04374543203e636524270777402af92f43dfb1ac6d24767f4a6118122e8a12d6c45b8503bc9f046405498d384f09d7d6459da2f55f0ea75c9271c43',
  },
  {
    family: /^bettermob[-_.].*\.jar$/i, file: 'bettermob-1.3.0.jar', size: 745_157,
    url: 'https://cdn.modrinth.com/data/Ub5HeGCV/versions/HGq3NKgT/bettermob-1.3.0.jar',
    sha512: '5f4f211e6259236528aea294390f8357f5eb8af6f1f0d5f4222762a2f69c307357721b6a354e496b0c29673d421a9a6a867e02d10a1a2e8f1418fa799eb9d070',
  },
  { family: /^mcw-?mob-?pack[-_.].*\.jar$/i, file: `mcw-mob-pack-${MCW_MOB_PACK.version}.jar`, size: MCW_MOB_PACK.bytes, url: null, sha512: MCW_MOB_PACK.sha512 },
] as const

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

/** Takes back only what `ensurePaperServer` has put, known by its content. What Paper itself has made stays: Vanilla does not look at it. */
export async function removeOurPaper(dir: string, keep: (name: string) => boolean): Promise<void> {
  if (!keep(PAPER_JAR) && (await hashFile(join(dir, PAPER_JAR), 'sha256')) === PAPER.sha256) await rm(join(dir, PAPER_JAR))
  const plugins = join(dir, 'plugins'), stats = join(plugins, 'bStats', 'config.yml')
  if (keep('plugins') || !(await isFolder(plugins))) return
  for (const { file, sha512 } of MOB_PLUGINS) if ((await hashFile(join(plugins, file), 'sha512')) === sha512) await rm(join(plugins, file))
  if ((await isFolder(join(plugins, 'bStats'))) && (await readFile(stats, 'utf8').catch(() => null)) === STATS) await rm(stats)
  // Only empty folders go.
  for (const folder of [join(plugins, 'bStats'), plugins]) await rmdir(folder).catch(() => undefined)
}

export async function ensurePaperServer(dir: string, versionId: string, onProgress: (fraction: number) => void, signal: AbortSignal, fetchImpl: typeof fetch): Promise<string> {
  if (versionId !== PAPER_VERSION) throw new LauncherError('INVALID_INPUT', { details: `no pinned Paper for ${versionId}` })
  const plugins = join(dir, 'plugins')
  await mkdir(plugins, { recursive: true })
  const total = PAPER.size + MOB_PLUGINS.reduce((sum, p) => sum + p.size, 0)
  if ((await hashFile(join(dir, PAPER_JAR), 'sha256')) !== PAPER.sha256) await putAside(join(dir, PAPER_JAR))
  await download(PAPER.url, join(dir, PAPER_JAR), { algo: 'sha256', hash: PAPER.sha256, size: PAPER.size }, (done) => onProgress(done / total), signal, fetchImpl)
  let before = PAPER.size
  for (const plugin of MOB_PLUGINS) {
    // Two versions of one plugin stop the server: another one makes room for the pinned one.
    for (const name of await readdir(plugins)) if (plugin.family.test(name) && (await hashFile(join(plugins, name), 'sha512')) !== plugin.sha512) await putAside(join(plugins, name))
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
