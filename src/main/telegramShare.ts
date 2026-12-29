import { execFile, spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import type { TelegramShareResult } from '@shared/screenshots'

const exec = promisify(execFile)
const desktopMac = ['com.tdesktop.Telegram', 'org.telegram.desktop']
const nativeMac = 'ru.keepcoder.Telegram'
export const TELEGRAM_PROTOCOL = 'tg://'

export interface TelegramHost {
  platform: NodeJS.Platform
  appData: string
  protocolPath(): Promise<string | undefined>
  protocolName(): string
  openProtocol(): Promise<void>
  openMac(bundle: string, file?: string): Promise<void>
  fileExists(path: string): Promise<boolean>
  windowsVersion(path: string): Promise<string | undefined>
  launchWindows(path: string, args: string[]): Promise<void>
}

// Telegram Desktop 6.2.5 replaced -sendpath with the same -- used by the Send To shortcut.
function windowsFileMode(version: string | undefined): string | undefined {
  const parts = version?.match(/^(\d+)\.(\d+)\.(\d+)(?:\.\d+)?$/)
  if (!parts) return undefined
  const [major, minor, patch] = parts.slice(1).map(Number)
  if (!major || minor === undefined || patch === undefined) return undefined
  return major > 6 || (major === 6 && (minor > 2 || (minor === 2 && patch >= 5))) ? '--' : '-sendpath'
}

async function attempt(open: () => Promise<void>): Promise<boolean> {
  try {
    await open()
    return true
  } catch {
    return false
  }
}

function isWindowsTelegram(path: string): boolean {
  return /^[a-z]:[\\/]/i.test(path) && win32.basename(path).toLowerCase() === 'telegram.exe'
}

export async function shareToTelegram(
  host: TelegramHost,
  checkedPath: () => string,
  copy: () => Promise<void>,
): Promise<TelegramShareResult> {
  if (host.platform === 'darwin') {
    for (const bundle of desktopMac) {
      const path = checkedPath()
      if (await attempt(() => host.openMac(bundle, path))) return 'shared'
    }
    // ShareMenu opens the system chooser for all services. The native Telegram client gets the clipboard flow.
    for (const bundle of [nativeMac, ...desktopMac]) {
      checkedPath()
      if (await attempt(() => host.openMac(bundle))) {
        await copy()
        return 'copied'
      }
    }
    return 'unavailable'
  }

  let copied = false
  if (host.platform === 'win32') {
    const registered = await host.protocolPath()
    const installed = win32.join(host.appData, 'Telegram Desktop', 'Telegram.exe')
    for (const exe of new Set(registered ? [registered, installed] : [installed])) {
      if (!isWindowsTelegram(exe) || !await host.fileExists(exe)) continue
      const switchName = windowsFileMode(await host.windowsVersion(exe))
      const path = checkedPath()
      if (switchName && await attempt(() => host.launchWindows(exe, [switchName, path]))) return 'shared'
      await copy()
      copied = true
      if (await attempt(() => host.launchWindows(exe, []))) return 'copied'
      break
    }
  }

  // Store installations may register the protocol without exposing their Telegram.exe.
  if (!/^Telegram(?: Desktop)?$/i.test(host.protocolName())) return 'unavailable'
  checkedPath()
  if (!copied) await copy()
  return await attempt(host.openProtocol) ? 'copied' : 'unavailable'
}

export const telegramProcess = {
  async openMac(bundle: string, file?: string) {
    await exec('/usr/bin/open', file ? ['-b', bundle, file] : ['-b', bundle], { timeout: 5000 })
  },
  async fileExists(path: string) {
    return (await stat(path).catch(() => undefined))?.isFile() ?? false
  },
  async windowsVersion(path: string) {
    const root = process.env['SystemRoot']
    if (!root || !/^[a-z]:[\\/]/i.test(root)) return undefined
    const powershell = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = '$v=[Diagnostics.FileVersionInfo]::GetVersionInfo($env:MCWL_TELEGRAM_EXE); "$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart)"'
    const result = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, MCWL_TELEGRAM_EXE: path }, timeout: 5000, windowsHide: true,
    }).catch(() => undefined)
    return result?.stdout.trim()
  },
  launchWindows(file: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(file, args, { cwd: win32.dirname(file), detached: true, stdio: 'ignore', windowsHide: true })
      child.once('error', reject)
      child.once('spawn', () => {
        child.unref()
        resolve()
      })
    })
  },
}
