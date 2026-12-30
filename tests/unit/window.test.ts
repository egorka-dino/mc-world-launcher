import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, shell: { openExternal: vi.fn() } }))

const { mainWindowOptions, isAllowedExternalUrl } = await import('../../src/main/window')

describe('mainWindowOptions', () => {
  const o = mainWindowOptions('/x/preload.cjs', undefined, 'darwin')

  it('has the required size and macOS chrome', () => {
    expect(o).toMatchObject({
      width: 1000,
      height: 650,
      minWidth: 800,
      minHeight: 550,
      resizable: true,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 16 },
      backgroundColor: '#191b1f',
    })
  })

  it('has the required security web preferences', () => {
    expect(o.webPreferences).toEqual({
      preload: '/x/preload.cjs',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    })
  })

  it('uses the native title bar on Windows', () => {
    const windows = mainWindowOptions('/x/preload.cjs', undefined, 'win32')
    expect(windows.titleBarStyle).toBeUndefined()
    expect(windows.trafficLightPosition).toBeUndefined()
  })
})

describe('isAllowedExternalUrl', () => {
  it('allows only https URLs on the allow-list', () => {
    expect(isAllowedExternalUrl('https://mc-world.egorka.fun/')).toBe(true)
    expect(isAllowedExternalUrl('https://t.me/share/url?url=https%3A%2F%2Fjoin.mcworld.egorka.fun%2Fj%2FABCDEFGH&text=Server')).toBe(true)
    for (const raw of ['https://t.me/', 'https://t.me/someone', 'https://t.me.evil.example/share/url', 'tg://msg_url?url=x']) expect(isAllowedExternalUrl(raw), raw).toBe(false)
    expect(isAllowedExternalUrl('http://mc-world.egorka.fun/')).toBe(false)
    expect(isAllowedExternalUrl('https://evil.example/')).toBe(false)
    expect(isAllowedExternalUrl('https://mc-world.egorka.fun.evil.example/')).toBe(false)
    expect(isAllowedExternalUrl('https://modrinth.com/shader/Complementary-Reimagined')).toBe(true)
    expect(isAllowedExternalUrl('https://modrinth.com:8443/mod/sodium')).toBe(false)
    expect(isAllowedExternalUrl('https://modrinth.com/account')).toBe(false)
    expect(isAllowedExternalUrl('https://github.com/egorka-dino/iskorka')).toBe(true)
    expect(isAllowedExternalUrl('https://github.com/somebody/iskorka')).toBe(false)
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isAllowedExternalUrl('not a url')).toBe(false)
  })
})
