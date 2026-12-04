import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

const sha1 = (b: Buffer): string => createHash('sha1').update(b).digest('hex')

export interface MiniFile {
  /** URL path on the fixture server, e.g. `/libs/lib1.jar`. */
  urlPath: string
  /** Where the file lands relative to the game dir. */
  relPath: string
  body: Buffer
  sha1: string
  kind: 'jar' | 'library' | 'asset' | 'index' | 'json' | 'log'
}

export interface MiniVersion {
  id: string
  /** The version JSON as the server serves it (urls point at the server). */
  json: Record<string, unknown>
  jsonBody: Buffer
  jsonSha1: string
  files: MiniFile[]
}

/** A valid ZIP with one stored entry: the installer validates jars as zip archives. */
export function makeZip(entryName: string, data: Buffer): Buffer {
  const name = Buffer.from(entryName)
  const crc = crc32(data)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(data.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(name.length, 28)
  const centralOffset = local.length + name.length + data.length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + name.length, 12)
  end.writeUInt32LE(centralOffset, 16)
  return Buffer.concat([local, name, data, central, name, end])
}

/** Deterministic content so sha1s are stable; `seed` makes two fixtures differ. */
function content(label: string, size: number): Buffer {
  const chunk = Buffer.from(`${label}:`)
  return Buffer.concat(Array.from({ length: Math.ceil(size / chunk.length) }, () => chunk)).subarray(0, size)
}

/** A tiny but structurally real version: client jar, 3 libraries, an asset index with 5 objects. */
export function buildMiniVersion(base: string, id = 'test-1.0'): MiniVersion {
  const files: MiniFile[] = []
  const clientBody = makeZip('client.txt', content('client-jar', 4096))
  files.push({ urlPath: '/client/client.jar', relPath: `versions/${id}/${id}.jar`, body: clientBody, sha1: sha1(clientBody), kind: 'jar' })

  const libraries = [1, 2, 3].map((n) => {
    const body = makeZip(`lib${n}.txt`, content(`library-${n}`, 2048 + n * 100))
    const path = `org/test/lib${n}/1.0/lib${n}-1.0.jar`
    files.push({ urlPath: `/libs/${path}`, relPath: `libraries/${path}`, body, sha1: sha1(body), kind: 'library' })
    return { name: `org.test:lib${n}:1.0`, downloads: { artifact: { path, sha1: sha1(body), size: body.length, url: `${base}/libs/${path}` } } }
  })

  const objects: Record<string, { hash: string; size: number }> = {}
  for (let n = 1; n <= 5; n++) {
    const body = content(`asset-${n}`, 1000 + n * 50)
    const hash = sha1(body)
    objects[`minecraft/sounds/test${n}.ogg`] = { hash, size: body.length }
    files.push({ urlPath: `/assets/${hash.slice(0, 2)}/${hash}`, relPath: `assets/objects/${hash.slice(0, 2)}/${hash}`, body, sha1: hash, kind: 'asset' })
  }
  const indexBody = Buffer.from(JSON.stringify({ objects }))
  const indexSha1 = sha1(indexBody)
  files.push({ urlPath: '/indexes/test.json', relPath: `assets/indexes/${indexSha1}.json`, body: indexBody, sha1: indexSha1, kind: 'index' })

  const logBody = Buffer.from('<Configuration status="warn"><Appenders/></Configuration>')
  files.push({ urlPath: '/log/client-1.12.xml', relPath: 'assets/log_configs/client-1.12.xml', body: logBody, sha1: sha1(logBody), kind: 'log' })

  const json = {
    id,
    type: 'release',
    time: '2026-01-01T00:00:00+00:00',
    releaseTime: '2026-01-01T00:00:00+00:00',
    mainClass: 'net.test.Main',
    minimumLauncherVersion: 21,
    assets: 'test',
    assetIndex: { id: 'test', sha1: indexSha1, size: indexBody.length, totalSize: 10_000, url: `${base}/indexes/test.json` },
    downloads: { client: { sha1: sha1(clientBody), size: clientBody.length, url: `${base}/client/client.jar` } },
    libraries,
    logging: { client: { argument: '-Dlog4j.configurationFile=${path}', type: 'log4j2-xml', file: { id: 'client-1.12.xml', sha1: sha1(logBody), size: logBody.length, url: `${base}/log/client-1.12.xml` } } },
    javaVersion: { component: 'java-runtime-delta', majorVersion: 21 },
    arguments: { game: ['--username', '${auth_player_name}'], jvm: ['-cp', '${classpath}'] },
  }
  const jsonBody = Buffer.from(JSON.stringify(json))
  return { id, json, jsonBody, jsonSha1: sha1(jsonBody), files }
}

export interface FixtureServer {
  baseUrl: string
  version: MiniVersion
  /** Every request path in arrival order (including the version JSON). */
  requests: string[]
  /** Paths whose response completed. */
  completed: string[]
  /** Delay every response of paths matching `pattern` by `ms`. */
  delay(pattern: RegExp, ms: number): void
  /** Serve wrong bytes for the first `times` requests of paths matching `pattern` (Infinity = always). */
  corrupt(pattern: RegExp, times: number): void
  /** Number of requests for non-metadata files (everything except the version JSON and asset index). */
  fileRequests(): number
  reset(): void
  close(): Promise<void>
}

export async function startFixtureServer(): Promise<FixtureServer> {
  const delays: { pattern: RegExp; ms: number }[] = []
  const corruptions: { pattern: RegExp; left: number }[] = []
  const requests: string[] = []
  const completed: string[] = []
  const holder: { version?: MiniVersion } = {}
  const server: Server = createServer((req, res) => {
    const version = holder.version!
    const path = req.url ?? '/'
    requests.push(path)
    const bodies = new Map<string, Buffer>([[`/${version.id}.json`, version.jsonBody], ...version.files.map((f): [string, Buffer] => [f.urlPath, f.body])])
    let body = bodies.get(path)
    if (!body) {
      res.statusCode = 404
      res.end('not found')
      return
    }
    const c = corruptions.find((x) => x.pattern.test(path) && x.left > 0)
    if (c) {
      c.left--
      body = Buffer.from(body).fill(0x58) // same length, wrong bytes
    }
    const ms = delays.find((d) => d.pattern.test(path))?.ms ?? 0
    const send = (): void => {
      if (res.destroyed) return
      res.setHeader('content-length', body!.length)
      res.end(body, () => completed.push(path))
    }
    if (ms > 0) setTimeout(send, ms)
    else send()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const version = (holder.version = buildMiniVersion(baseUrl))
  return {
    baseUrl,
    version,
    requests,
    completed,
    delay: (pattern, ms) => void delays.push({ pattern, ms }),
    corrupt: (pattern, times) => void corruptions.push({ pattern, left: times }),
    fileRequests: () => requests.filter((p) => !p.endsWith('.json')).length,
    reset: () => {
      requests.length = 0
      completed.length = 0
      delays.length = 0
      corruptions.length = 0
    },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) }),
  }
}
