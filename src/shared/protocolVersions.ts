import { SUPPORTED_VERSIONS } from './versions'

/**
 * Which releases speak a network protocol (the number in a server's status reply). Several releases can share one.
 * From PrismarineJS/minecraft-data `protocolVersions.json` (releases since 1.7.2, the first with this status protocol);
 * 1.21.1, 1.21.6, 1.21.11, 26.3 and 26.4 were compared with `version.json` inside the client JARs. A release newer than this
 * table is still found by the version text of the server.
 */
export const PROTOCOL_RELEASES: Readonly<Record<number, readonly string[]>> = {
  779: ['26.4.1'],
  778: ['26.4'],
  777: ['26.3'],
  776: ['26.2'],
  775: ['26.1.2', '26.1.1', '26.1'],
  774: ['1.21.11'],
  773: ['1.21.10', '1.21.9'],
  772: ['1.21.8', '1.21.7'],
  771: ['1.21.6'],
  770: ['1.21.5'],
  769: ['1.21.4'],
  768: ['1.21.3', '1.21.2'],
  767: ['1.21.1', '1.21'],
  766: ['1.20.6', '1.20.5'],
  765: ['1.20.4', '1.20.3'],
  764: ['1.20.2'],
  763: ['1.20.1', '1.20'],
  762: ['1.19.4'],
  761: ['1.19.3'],
  760: ['1.19.2', '1.19.1'],
  759: ['1.19'],
  758: ['1.18.2'],
  757: ['1.18.1', '1.18'],
  756: ['1.17.1'],
  755: ['1.17'],
  754: ['1.16.5', '1.16.4'],
  753: ['1.16.3'],
  751: ['1.16.2'],
  736: ['1.16.1'],
  735: ['1.16'],
  578: ['1.15.2'],
  575: ['1.15.1'],
  573: ['1.15'],
  498: ['1.14.4'],
  490: ['1.14.3'],
  485: ['1.14.2'],
  480: ['1.14.1'],
  477: ['1.14'],
  404: ['1.13.2'],
  401: ['1.13.1'],
  393: ['1.13'],
  340: ['1.12.2'],
  338: ['1.12.1'],
  335: ['1.12'],
  316: ['1.11.2', '1.11.1'],
  315: ['1.11'],
  210: ['1.10.2', '1.10.1', '1.10'],
  110: ['1.9.4', '1.9.3'],
  109: ['1.9.2'],
  108: ['1.9.1'],
  107: ['1.9'],
  47: ['1.8.9', '1.8.8', '1.8.7', '1.8.6', '1.8.5', '1.8.4', '1.8.3', '1.8.2', '1.8.1', '1.8'],
  5: ['1.7.10', '1.7.9', '1.7.8', '1.7.7', '1.7.6'],
  4: ['1.7.5', '1.7.4', '1.7.2'],
}

const PROTOCOL_OF = new Map(Object.entries(PROTOCOL_RELEASES).flatMap(([protocol, versions]) => versions.map((v) => [v, Number(protocol)] as const)))

export const protocolOf = (version: string): number | undefined => PROTOCOL_OF.get(version)

/** Quick Play (1.20+) looks the SRV record up itself; older versions get the address to connect to. */
export const usesQuickPlay = (version: string): boolean => (protocolOf(version) ?? Infinity) >= 763

/** What a server said about its version. */
export interface PingedVersion {
  protocol: number
  /** Free text: `1.21.4`, `Paper 1.21.4`, `Velocity 1.7.2-1.21.11`, `Requires MC 1.8 / 1.21`, or an advertisement. */
  name: string
  /** The protocol the question was asked with: proxies and ViaVersion answer with the same number when they accept it. */
  asked: number
}

const parts = (version: string): number[] => version.split('.').map(Number)
export function compareVersions(a: string, b: string): number {
  const x = parts(a), y = parts(b)
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

interface NamedVersions {
  exact: string | null
  accepts(version: string): boolean
}

/** Releases named in the text: one release, or everything between the lowest and the highest one (`1.8 / 1.21`, `1.20.x`, `1.19+`). */
function readVersions(text: string, releases: readonly string[]): NamedVersions | null {
  const found = [...text.replace(/\u00a7./g, '').matchAll(/([<>\u2264\u2265~]\s*)?(?<![\d.])(\d+\.\d+(?:\.\d+)?)(\.x|x|\s?\+)?(?![\d.]*\d)/gi)]
    .map((m) => ({ version: m[2]!, open: m[3]?.trim() === '+', family: /x/i.test(m[3] ?? ''), marked: m[1] !== undefined }))
    .filter(({ version }) => releases.includes(version))
    .sort((a, b) => compareVersions(a.version, b.version))
  const low = found[0], high = found.at(-1)
  if (!low || !high) return null
  if (found.length === 1 && !low.open && !low.family && !low.marked) return { exact: low.version, accepts: (v) => v === low.version }
  const open = found.some((f) => f.open)
  return {
    exact: null,
    accepts: (v) => compareVersions(v, low.version) >= 0 && (open || compareVersions(v, high.version) <= 0 || (high.family && v.startsWith(`${high.version}.`))),
  }
}

/**
 * The release to start for a server, or null when it said nothing usable. `releases` are the installable ones, newest first.
 *
 * - A server that names one release and accepts the protocol it was asked with only because of a translator (ViaVersion) gets its own release.
 * - Otherwise the protocol decides. Of the releases that share it: the selected one, then a verified one, then the one in the text, then the newest.
 * - An unknown protocol (a brand-new release, -1 of a proxy): the text decides, by the same preference.
 */
export function versionForServer(said: PingedVersion, releases: readonly string[], selected: string): string | null {
  const named = readVersions(said.name, releases)
  const exact = named?.exact ?? null
  if (exact && said.protocol === said.asked && protocolOf(exact) !== said.protocol) return exact
  const prefer = (fits: readonly string[]): string | null =>
    fits.find((v) => v === selected) ?? fits.find((v) => SUPPORTED_VERSIONS.includes(v)) ?? fits.find((v) => v === exact) ?? fits[0] ?? null
  const same = PROTOCOL_RELEASES[said.protocol] ?? []
  return prefer(releases.filter((v) => same.includes(v))) ?? (named ? prefer(releases.filter((v) => named.accepts(v))) : null)
}
