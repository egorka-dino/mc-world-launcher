import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Logger } from '@core/ports'
import { LauncherError } from '@shared/errors'
import { resourcePackIdSchema, WORKSHOP_PACK_NAME } from '@shared/resourcePacks'
import type { ResourcePackSelection, ResourcePackSetId } from '@shared/resourcePacks'
import { MC_WORLD_ORIGIN } from '../accounts/mcWorld'
import { isValid, xmclDownloader } from '../skins/fileSkinFiles'

const workshopFilename = 'MC World Workshop.zip'
const supported = new Set(['26.3', '26.4'])
const manifestSchema = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.int().positive(),
  versions: z.array(z.string()),
})
const packSchema = manifestSchema.extend({ id: resourcePackIdSchema, name: z.string().min(1) })
const catalogSchema = z.object({ packs: z.array(packSchema) })
const cachedPacksSchema = z.array(manifestSchema.extend({
  id: resourcePackIdSchema,
  filename: z.union([z.literal(workshopFilename), z.string().regex(/^MC World Set [a-f0-9-]{36}\.zip$/)]),
}))
type Pack = z.infer<typeof packSchema>
type CachedPack = z.infer<typeof cachedPacksSchema>[number]
type LoadCatalog = (selected?: ResourcePackSetId) => Promise<{ packs: Pack[]; legacy: boolean }>

async function regularFile(path: string): Promise<boolean> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return false
  if (!info.isFile()) throw new Error(`expected a regular file at ${path}`)
  return true
}

async function writeAtomically(path: string, value: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, value, { flag: 'wx' })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

export function updatePackList(options: string, key: string, managed: ReadonlySet<string>, active?: string): string {
  const pattern = new RegExp(`^${key}:([^\\r\\n]*)`, 'm')
  const match = pattern.exec(options)
  if (!match) {
    if (!active) return options
    const newline = options.includes('\r\n') ? '\r\n' : '\n'
    const separator = options && !options.endsWith('\n') ? newline : ''
    return `${options}${separator}${key}:${JSON.stringify([active])}${newline}`
  }
  const packs = z.array(z.string()).parse(JSON.parse(match[1]!))
  const next = packs.filter((pack, index) => !managed.has(pack) || (pack === active && packs.indexOf(pack) === index))
  if (active && !next.includes(active)) next.push(active)
  if (next.length === packs.length && next.every((pack, index) => pack === packs[index])) return options
  return options.replace(pattern, () => `${key}:${JSON.stringify(next)}`)
}

export class ResourcePacks {
  private readonly download = xmclDownloader()

  constructor(private readonly logger: Logger, private readonly origin = MC_WORLD_ORIGIN) {}

  async catalog(token?: string, selected?: ResourcePackSetId): ReturnType<LoadCatalog> {
    const path = '/api/launcher/resource-packs'
    const query = selected ? `?${new URLSearchParams({ selected })}` : ''
    const response = await this.request(path + query, token)
    if (response.status !== 404) {
      const { packs } = catalogSchema.parse(await this.json(response, token))
      return { packs: token ? packs : packs.filter(({ id }) => id === 'workshop'), legacy: false }
    }

    await response.body?.cancel()
    const legacy = await this.request('/api/items/resource-packs/current.json')
    if (legacy.status === 404) {
      await legacy.body?.cancel()
      return { packs: [], legacy: true }
    }
    const meta = manifestSchema.parse(await this.json(legacy))
    return { packs: [{ ...meta, id: 'workshop', name: WORKSHOP_PACK_NAME }], legacy: true }
  }

  async prepare(gameDir: string, versionId: string, selection: ResourcePackSelection,
    load: LoadCatalog = (selected) => this.catalog(undefined, selected)): Promise<void> {
    const directory = join(gameDir, 'resourcepacks')
    const index = join(gameDir, '.mc-world-resource-packs.json')
    const cached = await regularFile(index) ? cachedPacksSchema.parse(JSON.parse(await readFile(index, 'utf8'))) : []
    const managed = new Set([workshopFilename, ...cached.map(({ filename }) => filename)].map((name) => `file/${name}`))
    const filename = selection === 'none' || !supported.has(versionId)
      ? undefined
      : await this.resolvePack(directory, index, cached, versionId, selection, load)
    const active = filename && `file/${filename}`
    if (active) managed.add(active)

    const path = join(gameDir, 'options.txt')
    const before = await regularFile(path) ? await readFile(path, 'utf8') : ''
    const selected = updatePackList(before, 'resourcePacks', managed, active)
    const after = updatePackList(selected, 'incompatibleResourcePacks', managed)
    if (after !== before) await writeAtomically(path, after)
  }

  private async resolvePack(directory: string, index: string, cached: CachedPack[], versionId: string,
    selection: Pack['id'], load: LoadCatalog): Promise<string | undefined> {
    let id = selection
    let catalogLoaded = false
    try {
      // The unfiltered catalog may omit sets that have not been built yet.
      const { packs, legacy } = await load(id === 'workshop' ? undefined : id)
      catalogLoaded = true
      let pack = packs.find((entry) => entry.id === id)
      if (!pack && id !== 'workshop') {
        if (legacy) {
          const cachedFilename = await this.cachedFilename(directory, cached, id, versionId)
          if (cachedFilename) return cachedFilename
        } else {
          this.logger.warn('selected resource pack is unavailable; using Workshop', { id })
        }
        id = 'workshop'
        pack = packs.find((entry) => entry.id === id)
      }
      if (!pack?.versions.includes(versionId)) return

      const previous = cached.find((entry) => entry.id === id)
      const filename = previous?.filename ?? (id === 'workshop' ? workshopFilename : `MC World Set ${randomUUID()}.zip`)
      const { sha256, size, versions } = pack
      await this.refresh(directory, filename, pack)
      if (previous?.sha256 !== sha256 || previous.size !== size || previous.versions.join() !== versions.join()) {
        const next = [...cached.filter((entry) => entry.id !== id), { id, filename, sha256, size, versions }]
        await writeAtomically(index, JSON.stringify(next))
      }
      return filename
    } catch (error) {
      this.logger.warn('could not refresh MC World resource pack', { id, error: error instanceof Error ? error.message : String(error) })
      return this.cachedFilename(directory, cached, id, versionId, !catalogLoaded)
    }
  }

  private async cachedFilename(directory: string, cached: CachedPack[], id: Pack['id'], versionId: string,
    allowLegacyWorkshop = false): Promise<string | undefined> {
    const previous = cached.find((entry) => entry.id === id)
    if (!previous) {
      // Versions before the selector cached Workshop without metadata.
      if (allowLegacyWorkshop && id === 'workshop' && await regularFile(join(directory, workshopFilename))) return workshopFilename
      return
    }
    const pinned = this.pinned(directory, previous.filename, previous)
    if (previous.versions.includes(versionId) && await regularFile(pinned.path) && await isValid(pinned)) return previous.filename
  }

  private pinned(directory: string, filename: string, { sha256, size }: Pick<Pack, 'sha256' | 'size'>) {
    return {
      path: join(directory, filename),
      url: new URL(`/api/items/resource-packs/${sha256}.zip`, this.origin).href,
      sha256,
      size,
    }
  }

  private async refresh(directory: string, filename: string, pack: Pack): Promise<void> {
    const pinned = this.pinned(directory, filename, pack)
    if (await regularFile(pinned.path) && await isValid(pinned)) return
    const temporary = { ...pinned, path: `${pinned.path}.${randomUUID()}.download` }
    try {
      await mkdir(directory, { recursive: true })
      await this.download([temporary], AbortSignal.timeout(45_000))
      if (!await isValid(temporary)) throw new Error('resource pack ZIP checksum mismatch')
      await rename(temporary.path, pinned.path)
      this.logger.info('updated MC World resource pack', { id: pack.id, sha256: pack.sha256 })
    } finally {
      await rm(temporary.path, { force: true })
    }
  }

  private request(path: string, token?: string) {
    return fetch(new URL(path, this.origin), {
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      redirect: 'error', signal: AbortSignal.timeout(5_000),
    })
  }

  private async json(response: Response, token?: string): Promise<unknown> {
    if (response.ok) return response.json()
    await response.body?.cancel()
    if (token && response.status === 401) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
    throw new LauncherError('ACCOUNT_UNAVAILABLE', { details: `resource pack catalog HTTP ${response.status}` })
  }
}
