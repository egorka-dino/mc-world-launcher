import { createHash } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { paintCape } from './skinArt'

export interface MockPlugin { slug: string; side: 'client' | 'server' | 'both'; versions: { minecraft: string[] }[]; [more: string]: unknown }

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
export const releaseUrl = (repository: string, tag: string, file: string): string => `https://github.com/egorka-dino/${repository}/releases/download/${tag}/${file}`

/** The plugin catalog of the site, contract v1: `/api/launcher/features`, `/api/launcher/plugins[/{slug}]`, the pictures, and files of releases. */
export class PluginSite {
  private readonly tickets = new Map<string, string>()
  /** `unknown` — anything the site might send by mistake. */
  plugins: unknown[] = []
  /** Files of releases by their address on GitHub. */
  readonly files = new Map<string, Buffer>()
  broken = false

  enable(subject: string, on: boolean): void {
    if (on) this.tickets.set(subject, `ticket-${subject}`)
    else this.tickets.delete(subject)
  }

  /** The address of a picture as it is stored; `answer` adds the origin and the key. */
  static readonly picture = `/api/plugins/images/${'a'.repeat(64)}.png`

  add(plugin: Partial<MockPlugin> & { slug: string }, jar: Buffer, version: { version: string; minecraft?: string[]; publishedAt?: string; [more: string]: unknown }): void {
    const url = releaseUrl(plugin.slug, `v${version.version}`, `${plugin.slug}-${version.version}.jar`)
    this.files.set(url, jar)
    const full = {
      minecraft: ['26.3'], publishedAt: '2026-12-20T10:00:00.000Z', changelog: '', dependencies: [], config: [],
      file: { name: `${plugin.slug}-${version.version}.jar`, url, sha256: sha256(jar), size: jar.length }, ...version,
    }
    const known = this.plugins.find((one): one is MockPlugin => (one as MockPlugin | null)?.slug === plugin.slug)
    if (known) known.versions.unshift(full)
    else this.plugins.push({
      name: plugin.slug, summary: `Что умеет ${plugin.slug}`, description: '# Описание', side: 'client', loader: 'fabric', icon: PluginSite.picture, cover: null,
      gallery: [{ url: PluginSite.picture, alt: 'Снимок' }], repository: `https://github.com/egorka-dino/${plugin.slug}`, license: 'MIT', requirements: [], stage: 'experimental', ...plugin, versions: [full],
    })
  }

  async answer(url: URL, origin: string, signedIn: (scope: string) => string | null, quietly: () => string | null, res: ServerResponse): Promise<boolean> {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }).end(JSON.stringify(body))
      return true
    }
    const { pathname, searchParams } = url
    if (pathname === '/__mock/release') {
      const bytes = this.files.get(searchParams.get('url') ?? '')
      if (!bytes) return json(404, {})
      res.writeHead(200, { 'Content-Type': 'application/java-archive', 'Content-Length': String(bytes.length) }).end(bytes)
      return true
    }
    if (pathname.startsWith('/api/plugins/images/')) {
      if (![...this.tickets.values()].includes(searchParams.get('ticket') ?? '')) return json(404, { error: 'Не найдено.' })
      const png = paintCape({ base: '#5b3fa8', edge: '#24304f', emblem: '#ffd76a' }).png()
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(png.length) }).end(png)
      return true
    }
    if (pathname === '/api/launcher/features') {
      const subject = signedIn('launcher:profile')
      if (subject === null) return true
      return this.broken ? json(503, { error: 'temporarily_unavailable' }) : json(200, { features: this.tickets.has(subject) ? ['mcworld_plugins'] : [] })
    }
    const found = /^\/api\/launcher\/plugins(?:\/([^/]+))?$/.exec(pathname)
    if (!found) return false
    const ticket = this.tickets.get(quietly() ?? '')
    if (!ticket) return json(404, { error: 'Не найдено.' })
    const picture = (path: unknown) => (typeof path === 'string' && path.startsWith('/') ? `${origin}${path}?ticket=${ticket}` : path)
    const ready = (plugin: unknown) => {
      if (typeof plugin !== 'object' || !plugin) return plugin
      const { icon, cover, gallery } = plugin as { icon?: unknown; cover?: unknown; gallery?: { url: unknown }[] }
      return { ...plugin, icon: picture(icon), cover: picture(cover), gallery: gallery?.map((item) => ({ ...item, url: picture(item.url) })) }
    }
    const all = this.plugins as MockPlugin[], strange = (p: unknown) => typeof p !== 'object' || !p
    if (found[1]) {
      const plugin = all.find((p) => !strange(p) && p.slug === found[1])
      return plugin ? json(200, ready(plugin)) : json(404, { error: 'Не найдено.' })
    }
    const side = searchParams.get('side'), minecraft = searchParams.get('minecraft')
    return json(200, {
      schema: 1,
      plugins: all.filter((p) => strange(p) || !side || !p.side || p.side === side || p.side === 'both')
        .map((p) => (!strange(p) && minecraft && Array.isArray(p.versions) ? { ...p, versions: p.versions.filter((v) => !Array.isArray(v.minecraft) || v.minecraft.includes(minecraft)) } : p)).map(ready),
    })
  }
}
