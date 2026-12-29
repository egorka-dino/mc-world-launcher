import { describe, expect, it, vi } from 'vitest'
import { shareToTelegram } from '../../src/main/telegramShare'
import type { TelegramHost } from '../../src/main/telegramShare'

const macFile = '/tmp/Папка игры/снимок замка.png'
const winFile = 'C:\\Папка игры\\снимок замка.png'
const exe = 'D:\\Программы\\Telegram.exe'
const unavailable = () => Promise.reject(new Error('Unavailable'))

function fixture(platform: NodeJS.Platform) {
  const host = {
    platform,
    appData: 'C:\\Users\\Player\\AppData\\Roaming',
    protocolPath: vi.fn<TelegramHost['protocolPath']>(async () => undefined),
    protocolName: vi.fn(() => ''),
    openProtocol: vi.fn(async () => undefined),
    openMac: vi.fn<TelegramHost['openMac']>(unavailable),
    fileExists: vi.fn<TelegramHost['fileExists']>(async () => false),
    windowsVersion: vi.fn<TelegramHost['windowsVersion']>(async () => undefined),
    launchWindows: vi.fn<TelegramHost['launchWindows']>(async () => undefined),
  } satisfies TelegramHost
  const copy = vi.fn(async () => undefined)
  const file = vi.fn(() => platform === 'darwin' ? macFile : winFile)
  return { host, copy, file, share: () => shareToTelegram(host, file, copy) }
}

describe('Telegram screenshot sharing', () => {
  it('tries the two Mac Telegram Desktop bundle IDs and passes the filename intact', async () => {
    const { host, copy, share } = fixture('darwin')
    host.openMac.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
    expect(await share()).toBe('shared')
    expect(host.openMac).toHaveBeenCalledExactlyOnceWith('com.tdesktop.Telegram', macFile)
    host.openMac.mockReset().mockRejectedValueOnce(new Error('missing')).mockResolvedValueOnce(undefined)
    expect(await share()).toBe('shared')
    expect(host.openMac.mock.calls).toEqual([
      ['com.tdesktop.Telegram', macFile], ['org.telegram.desktop', macFile],
    ])
    expect(copy).not.toHaveBeenCalled()
  })

  it('opens the native Mac client without a file and copies the screenshot', async () => {
    const { host, copy, share } = fixture('darwin')
    host.openMac.mockImplementation(async (bundle, file) => {
      if (bundle !== 'ru.keepcoder.Telegram' || file) await unavailable()
    })
    expect(await share()).toBe('copied')
    expect(host.openMac).toHaveBeenLastCalledWith('ru.keepcoder.Telegram')
    expect(copy).toHaveBeenCalledOnce()
  })

  it.each([['7.5.4.0', '--'], ['6.2.5', '--'], ['6.2.4', '-sendpath'], ['5.16.0', '-sendpath']])(
    'passes one intact Windows filename using the switch for %s',
    async (version, mode) => {
      const { host, copy, share } = fixture('win32')
      host.protocolPath.mockResolvedValue(exe)
      host.fileExists.mockResolvedValue(true)
      host.windowsVersion.mockResolvedValue(version)
      expect(await share()).toBe('shared')
      expect(host.launchWindows).toHaveBeenCalledExactlyOnceWith(exe, [mode, winFile])
      expect(copy).not.toHaveBeenCalled()
    },
  )

  it('uses the standard Windows installation when the registered handler is another executable', async () => {
    const { host, share } = fixture('win32')
    const installed = 'C:\\Users\\Player\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe'
    host.protocolPath.mockResolvedValue('C:\\Program Files\\OtherClient.exe')
    host.fileExists.mockImplementation(async path => path === installed)
    host.windowsVersion.mockResolvedValue('7.5.4')
    expect(await share()).toBe('shared')
    expect(host.launchWindows).toHaveBeenCalledExactlyOnceWith(installed, ['--', winFile])
  })

  it('copies before opening the Windows client without arguments if the file launch fails', async () => {
    const { host, copy, share } = fixture('win32')
    host.protocolPath.mockResolvedValue(exe)
    host.fileExists.mockResolvedValue(true)
    host.windowsVersion.mockResolvedValue('7.5.4')
    host.launchWindows.mockRejectedValueOnce(new Error('failed'))
    expect(await share()).toBe('copied')
    expect(host.launchWindows.mock.calls).toEqual([[exe, ['--', winFile]], [exe, []]])
    expect(copy.mock.invocationCallOrder[0]).toBeLessThan(host.launchWindows.mock.invocationCallOrder[1]!)
  })

  it('uses the clipboard and the Telegram protocol for a Store installation', async () => {
    const { host, copy, share } = fixture('win32')
    host.protocolName.mockReturnValue('Telegram Desktop')
    expect(await share()).toBe('copied')
    expect(copy).toHaveBeenCalledBefore(host.openProtocol)
    expect(host.launchWindows).not.toHaveBeenCalled()
  })

  it.each(['darwin', 'win32'] as const)('reports no Telegram installation on %s without touching the clipboard', async platform => {
    const { host, copy, share } = fixture(platform)
    host.protocolName.mockReturnValue('Other client')
    expect(await share()).toBe('unavailable')
    expect(copy).not.toHaveBeenCalled()
    expect(host.openProtocol).not.toHaveBeenCalled()
  })

  it('revalidates immediately before launching after Windows detection', async () => {
    const { host, file, share } = fixture('win32')
    host.protocolPath.mockResolvedValue(exe)
    host.fileExists.mockResolvedValue(true)
    host.windowsVersion.mockResolvedValue('7.5.4')
    file.mockImplementation(() => { throw new Error('stale') })
    await expect(share()).rejects.toThrow('stale')
    expect(host.launchWindows).not.toHaveBeenCalled()
  })
})
