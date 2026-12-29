import { createHash } from 'node:crypto'
import { Modrinth } from '../../src/adapters/minecraft/modrinth'

/** No test but those about the limits themselves may depend on how fast the computer is. */
export const LONG = { catalogMs: 20_000, needsMs: 20_000, quietMs: 20_000 }

export const sha512 = (bytes: Buffer): string => createHash('sha512').update(bytes).digest('hex')

interface Published { id: string; version: string; jar: Buffer; type: 'release' | 'beta' | 'alpha'; at: number; loaders: string[]; games: string[]; ext: string; needs: { project?: string; version?: string; type?: string }[] }
/** Modrinth with the projects of a test. What is published later is newer. */
export class ModrinthSite {
  readonly projects = new Map<string, Published[]>()
  /** The paths of all questions, and how many files have been given. */
  readonly asked: string[] = []
  files = 0
  api: 'ok' | 'offline' | 'hangs' = 'ok'
  cdn: 'ok' | 'spoiled' | 'hangs' = 'ok'
  private day = 0

  constructor(private readonly game: string, private readonly loader = 'fabric') {}

  /** `id` of the version is made of the project and the version. */
  publish(project: string, version: string, jar: Buffer, more: Partial<Omit<Published, 'version' | 'jar'>> = {}): string {
    const id = more.id ?? `${project}${version.replace(/[^a-z0-9]/gi, '')}`.slice(0, 32)
    const all = this.projects.get(project) ?? []
    this.projects.set(project, [{ id, version, jar, type: 'release', at: ++this.day, loaders: [this.loader], games: [this.game], ext: 'jar', needs: [], ...more }, ...all])
    return id
  }

  private json(project: string, { id, version, jar, type, at, loaders, games, ext, needs }: Published): object {
    return {
      id, project_id: project, version_number: version, version_type: type, date_published: new Date(Date.UTC(2026, 0, at)).toISOString(), game_versions: games, loaders,
      dependencies: needs.map((need) => ({ dependency_type: need.type ?? 'required', project_id: need.project ?? null, version_id: need.version ?? null })),
      files: [{ url: `https://cdn.modrinth.com/${id}.jar`, filename: `${project.toLowerCase()}-${version}.${ext}`, size: jar.length, primary: true, hashes: { sha512: sha512(jar) } }],
    }
  }
  private readonly all = () => [...this.projects].flatMap(([project, versions]) => versions.map((one) => ({ project, one })))

  readonly client = (): Modrinth => new Modrinth(async (input, init) => {
    const url = new URL(String(input)), hang = () => new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    if (url.hostname === 'cdn.modrinth.com') {
      this.files++
      if (this.cdn === 'hangs') return hang()
      const { jar } = this.all().find(({ one }) => url.pathname === `/${one.id}.jar`)!.one
      return new Response(this.cdn === 'spoiled' ? Buffer.alloc(jar.length) : jar)
    }
    const path = url.pathname.replace('/v2', '')
    this.asked.push(path)
    if (this.api === 'offline') throw new TypeError('fetch failed')
    if (this.api === 'hangs') return hang()
    if (path.startsWith('/version_files')) {
      const body = JSON.parse(String(init?.body)) as { hashes: string[]; loaders?: string[]; game_versions?: string[]; version_types?: string[] }
      return Response.json(Object.fromEntries(body.hashes.flatMap((hash) => {
        const here = this.all().find(({ one }) => sha512(one.jar) === hash)
        const one = path === '/version_files' ? here?.one : here && this.projects.get(here.project)!.filter((v) => v.loaders.some((l) => body.loaders!.includes(l)) && v.games.some((g) => body.game_versions!.includes(g)) && body.version_types!.includes(v.type)).sort((a, b) => b.at - a.at)[0]
        return here && one ? [[hash, this.json(here.project, one)]] : []
      })))
    }
    const [, kind, id = '', rest] = path.split('/')
    if (kind === 'version') {
      const found = this.all().find(({ one }) => one.id === id)
      if (found) return Response.json(this.json(found.project, found.one))
    }
    const versions = kind === 'project' ? this.projects.get(id) : undefined
    if (versions) return Response.json(rest ? versions.map((one) => this.json(id, one)) : { id, title: id, description: '', downloads: 1, icon_url: null })
    return new Response(null, { status: 404 })
  })
}
