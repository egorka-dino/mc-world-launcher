import { execFile } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { interfaceOf, isTunnelInterface, parseMacRouteGet, parseWindowsRoutes, windowsRouteTo } from './netEnv'
import type { NetEnv } from './netEnv'

/** Reads the routing table in the network window (its preload has Node), for connection diagnostics only. */

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 3000, windowsHide: true, encoding: 'utf8' }, (err, stdout) => resolve(err ? '' : stdout))
  })

const nameOfAddress = (ip: string): string | null => interfaceOf(ip, networkInterfaces())

export async function readNetEnv(platform: NodeJS.Platform = process.platform): Promise<NetEnv> {
  let internet: string | null = null
  if (platform === 'darwin') {
    internet = parseMacRouteGet(await run('/sbin/route', ['-n', 'get', '1.1.1.1']))
  } else if (platform === 'win32') {
    const toInternet = windowsRouteTo(parseWindowsRoutes(await run('route', ['print', '-4'])), '1.1.1.1')
    internet = toInternet ? nameOfAddress(toInternet.iface) ?? toInternet.iface : null
  }
  return { internetInterface: internet, vpn: internet && isTunnelInterface(internet) ? internet : null }
}

export function interfaceName(address: string): string | null {
  return nameOfAddress(address)
}
