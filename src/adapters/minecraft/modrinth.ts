import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { LauncherError } from '@shared/errors'
import { MOD_PAGE_SIZE, catalogModSchema, modIdSchema } from '@shared/mods'
import type { CatalogDetails, CatalogMod, ModDetailsRequest, ModPage, ModSearch, SourceKind } from '@shared/mods'
import { readLimited } from '../http/readLimited'

const API = 'https://api.modrinth.com/v2'
const CDN = 'https://cdn.modrinth.com'
/** `details` of a failure that is an answer: there is no such thing. */
export const NOT_THERE = 'Modrinth HTTP 404'
const MAX_FILE = 256 * 1024 * 1024
const headers = { 'User-Agent': 'egorka-dino/mc-world-launcher (https://github.com/egorka-dino/mc-world-launcher)' }
const cdnUrl = (value: string): boolean => {
  try {
    const url = new URL(value)
    return url.origin === CDN && !url.username && !url.password
  } catch {
    return false
  }
}

const projectSchema = catalogModSchema.omit({ id: true, icon: true }).extend({
  icon_url: z.string().nullish(),
  client_side: z.string().nullish(),
  server_side: z.string().nullish(),
})
const searchSchema = z.object({
  hits: z.array(projectSchema.extend({ project_id: modIdSchema })),
  total_hits: z.int().nonnegative(),
})
const detailsSchema = z.object({
  body: z.string(),
  categories: z.array(z.string()),
  additional_categories: z.array(z.string()).default([]),
  gallery: z.array(z.object({
    url: z.string(), raw_url: z.string().nullish(), title: z.string().nullish(), featured: z.boolean().default(false),
  })),
  downloads: catalogModSchema.shape.downloads,
  game_versions: z.array(z.string()),
})
export const modHashSchema = z.string().regex(/^[a-f0-9]{128}$/)
export const dependencySchema = z.object({
  dependency_type: z.enum(['required', 'optional', 'incompatible', 'embedded']),
  project_id: modIdSchema.nullish(),
  version_id: modIdSchema.nullish(),
  file_name: z.string().nullish(),
})
const fileSchema = z.object({
  url: z.string(),
  filename: z.string(),
  hashes: z.object({ sha512: modHashSchema }),
  size: z.int().positive(),
  primary: z.boolean(),
})
const versionSchema = z.object({
  id: modIdSchema,
  project_id: modIdSchema,
  version_number: z.string(),
  version_type: z.enum(['release', 'beta', 'alpha']),
  game_versions: z.array(z.string()),
  loaders: z.array(z.string()),
  date_published: z.iso.datetime({ offset: true }),
  dependencies: z.array(dependencySchema),
  files: z.array(fileSchema),
})
export type ModDependency = z.infer<typeof dependencySchema>
export type ModVersion = z.infer<typeof versionSchema>
export type ModFile = z.infer<typeof fileSchema>

function project(id: string, value: z.infer<typeof projectSchema>, kind?: SourceKind): CatalogMod {
  return {
    id, title: value.title, description: value.description, downloads: value.downloads,
    icon: value.icon_url && cdnUrl(value.icon_url) ? value.icon_url : null,
    ...(kind === 'server-mod' && value.client_side === 'required' ? { friends: true } : {}),
  }
}

/**
 * The Modrinth loaders a kind is filtered by, the best first: mods run on Fabric, shader packs are read by Iris, Paper loads the plugins
 * made for Spigot and Bukkit too. Resource packs have none.
 */
const LOADERS: Record<SourceKind, readonly string[]> = {
  mod: ['fabric'], shader: ['iris'], resourcepack: [], plugin: ['paper', 'spigot', 'bukkit'], 'server-mod': ['fabric'],
}
const isJar = (kind: SourceKind): boolean => kind === 'mod' || kind === 'plugin' || kind === 'server-mod'
const facets = (kind: SourceKind, version: string): string[][] => {
  const versions = [`versions:${version}`]
  switch (kind) {
    case 'mod': return [['project_type:mod'], ['categories:fabric'], versions, ['client_side!=unsupported']]
    case 'shader': return [['project_type:shader'], ['categories:iris'], versions]
    case 'resourcepack': return [['project_type:resourcepack'], versions]
    // Every plugin works on the server; the sides of such a project are often about its version for the game.
    case 'plugin': return [['project_type:plugin'], LOADERS.plugin.map((loader) => `categories:${loader}`), versions]
    case 'server-mod': return [['project_type:mod'], ['categories:fabric'], versions, ['server_side:required', 'server_side:optional']]
  }
}

export function jarFile(version: ModVersion, extension = '.jar'): ModFile | undefined {
  const jars = version.files.filter((file) => file.filename.toLowerCase().endsWith(extension) && cdnUrl(file.url) && file.size <= MAX_FILE)
  return jars.find((file) => file.primary) ?? (jars.length === 1 ? jars[0] : undefined)
}

export class Modrinth {
  constructor(private readonly request: typeof fetch = fetch) {}

  private async json<T>(path: string, schema: z.ZodType<T>, body?: object): Promise<T> {
    const response = await this.request(API + path, {
      headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers, redirect: 'error', signal: AbortSignal.timeout(15_000),
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new LauncherError('DOWNLOAD_FAILED', { details: `Modrinth HTTP ${response.status}` })
    }
    return schema.parse(JSON.parse(Buffer.from(await readLimited(response, 16 * 1024 * 1024)).toString('utf8')))
  }

  async search({ kind, query, version, offset }: ModSearch): Promise<ModPage> {
    const params = new URLSearchParams({
      query, offset: String(offset), limit: String(MOD_PAGE_SIZE),
      facets: JSON.stringify(facets(kind, version)),
    })
    const { hits, total_hits: total } = await this.json(`/search?${params}`, searchSchema)
    const next = offset + hits.length
    // The index of Modrinth lets a few mods without a server side through.
    const fit = kind === 'server-mod' ? hits.filter((hit) => hit.server_side !== 'unsupported') : hits
    return { items: fit.map((hit) => project(hit.project_id, hit, kind)), next: hits.length && next < total && next <= 10_000 ? next : null }
  }

  async project(id: string, kind?: SourceKind): Promise<CatalogMod> {
    return project(id, await this.json(`/project/${id}`, projectSchema), kind)
  }

  /** The id of a project by its name in the address. */
  async resolve(project: string): Promise<string> {
    return (await this.json(`/project/${encodeURIComponent(project)}`, z.object({ id: modIdSchema }))).id
  }

  async details({ id, kind, version }: ModDetailsRequest): Promise<CatalogDetails> {
    const [details, compatible] = await Promise.all([
      this.json(`/project/${id}`, detailsSchema),
      this.latest(id, version, kind).then(Boolean, () => null),
    ])
    return {
      body: details.body,
      categories: [...new Set([...details.categories, ...details.additional_categories])],
      gallery: details.gallery.sort((a, b) => Number(b.featured) - Number(a.featured)).flatMap(({ url, raw_url, title }) => {
        const image = raw_url && cdnUrl(raw_url) ? raw_url : url
        return cdnUrl(image) ? [{ url: image, title: title ?? null }] : []
      }),
      downloads: details.downloads,
      supportedVersions: details.game_versions,
      compatible,
      url: `https://modrinth.com/${kind === 'server-mod' ? 'mod' : kind}/${id}`,
    }
  }

  async version(id: string): Promise<ModVersion> {
    return this.json(`/version/${id}`, versionSchema)
  }

  /** The files of this kind with exactly these SHA-512; a file Modrinth does not know is not there. */
  async byHash(hashes: readonly string[], kind: SourceKind = 'mod'): Promise<Map<string, { version: ModVersion; file: ModFile }>> {
    const found = new Map<string, { version: ModVersion; file: ModFile }>()
    if (!hashes.length) return found
    const answer = await this.json('/version_files', z.record(z.string(), z.unknown()), { hashes, algorithm: 'sha512' })
    for (const hash of hashes) {
      const version = versionSchema.safeParse(answer[hash]).data
      const file = version?.files.find((one) => one.hashes.sha512 === hash && cdnUrl(one.url) && one.size <= MAX_FILE)
      if (version && file && LOADERS[kind].some((loader) => version.loaders.includes(loader))) found.set(hash, { version, file })
    }
    return found
  }

  /**
   * The newest releases for this place of the projects these files are of, one question for all of them. Several per file when the project has
   * separate files for Paper and Spigot: the best first.
   */
  async newest(hashes: readonly string[], gameVersion: string, kind: SourceKind): Promise<Map<string, ModVersion[]>> {
    const found = new Map<string, ModVersion[]>()
    if (!hashes.length) return found
    const answers = await Promise.all(LOADERS[kind].map((loader) => this.json('/version_files/update', z.record(z.string(), z.unknown()), {
      hashes, algorithm: 'sha512', loaders: [loader], game_versions: [gameVersion], version_types: ['release'],
    })))
    for (const answer of answers) for (const hash of hashes) {
      const version = versionSchema.safeParse(answer[hash]).data
      if (version?.version_type === 'release' && compatibleMod(version, gameVersion, kind) && jarFile(version)) found.set(hash, [...(found.get(hash) ?? []), version])
    }
    return found
  }

  /** When these files were published. */
  async published(hashes: readonly string[]): Promise<Map<string, number>> {
    if (!hashes.length) return new Map()
    const answer = await this.json('/version_files', z.record(z.string(), z.unknown()), { hashes, algorithm: 'sha512' })
    return new Map(hashes.flatMap((hash) => { const version = versionSchema.safeParse(answer[hash]).data; return version ? [[hash, Date.parse(version.date_published)] as const] : [] }))
  }

  /** The projects that do not work in the game, only on a server. */
  async serverOnly(ids: readonly string[]): Promise<Set<string>> {
    if (!ids.length) return new Set()
    const projects = await this.json(`/projects?${new URLSearchParams({ ids: JSON.stringify(ids) })}`, z.array(z.object({ id: modIdSchema, client_side: z.string().nullish() })))
    return new Set(projects.filter((one) => one.client_side === 'unsupported').map((one) => one.id))
  }

  /** `release` — nothing that is still being tested. */
  async latest(id: string, gameVersion: string, kind: SourceKind = 'mod', release = false): Promise<ModVersion | undefined> {
    const loaders = LOADERS[kind]
    const params = new URLSearchParams({ ...(loaders.length ? { loaders: JSON.stringify(loaders) } : {}), game_versions: JSON.stringify([gameVersion]) })
    const versions = await this.json(`/project/${id}/version?${params}`, z.array(versionSchema))
    const priority = { release: 0, beta: 1, alpha: 2 }
    // A project may have a file of its own for Paper beside the one for Spigot.
    const rank = (version: ModVersion) => loaders.findIndex((loader) => version.loaders.includes(loader))
    return versions
      .filter((version) => version.project_id === id && (!release || version.version_type === 'release') && compatibleMod(version, gameVersion, kind) && jarFile(version, isJar(kind) ? '.jar' : '.zip'))
      .sort((a, b) => priority[a.version_type] - priority[b.version_type] || rank(a) - rank(b) || Date.parse(b.date_published) - Date.parse(a.date_published))[0]
  }

  /** `onBytes` — how many more have come. */
  async download(file: ModFile, destination: string, cancel?: AbortSignal, onBytes?: (count: number) => void): Promise<void> {
    const timeout = AbortSignal.timeout(120_000), signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout
    const response = await this.request(file.url, { headers, redirect: 'error', signal })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new LauncherError('DOWNLOAD_FAILED', { details: `Modrinth CDN HTTP ${response.status}` })
    }
    const hash = createHash('sha512')
    let size = 0
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length
        if (size > file.size) return callback(new LauncherError('CHECKSUM_MISMATCH'))
        hash.update(chunk)
        onBytes?.(chunk.length)
        callback(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(destination, { flags: 'wx' }), { signal })
    if (size !== file.size || hash.digest('hex') !== file.hashes.sha512) throw new LauncherError('CHECKSUM_MISMATCH')
  }
}

export function compatibleMod(version: ModVersion, gameVersion: string, kind: SourceKind = 'mod'): boolean {
  const loaders = LOADERS[kind]
  return version.game_versions.includes(gameVersion) && (!loaders.length || loaders.some((loader) => version.loaders.includes(loader)))
}

const MOD_LOADERS = ['fabric', 'quilt', 'forge', 'neoforge']
/** One file for a server and for other loaders lists the needs of them all: what has no version for this server is not needed by it. */
export const listsOtherLoaders = (version: ModVersion, kind: SourceKind): boolean =>
  kind === 'plugin' ? version.loaders.some((loader) => MOD_LOADERS.includes(loader)) : kind === 'server-mod' && version.loaders.some((loader) => !['fabric', 'quilt'].includes(loader))
