import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, shell: { openExternal: vi.fn() } }))

const { mainWindowOptions, isAllowedExternalUrl } = await import('../../src/main/window')

describe('mainWindowOptions', () => {
  const o = mainWindowOptions('/x/preload.cjs')

  it('has the required size and macOS chrome', () => {
    expect(o).toMatchObject({
      width: 1000,
      height: 650,
      minWidth: 800,
      minHeight: 550,
      resizable: true,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 22 },
      backgroundColor: '#1a1d22',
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
})

describe('isAllowedExternalUrl', () => {
  it('allows only https URLs on the allow-list', () => {
    expect(isAllowedExternalUrl('https://mc-world.egorka.fun/')).toBe(true)
    expect(isAllowedExternalUrl('http://mc-world.egorka.fun/')).toBe(false)
    expect(isAllowedExternalUrl('https://evil.example/')).toBe(false)
    expect(isAllowedExternalUrl('https://mc-world.egorka.fun.evil.example/')).toBe(false)
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isAllowedExternalUrl('not a url')).toBe(false)
  })
})
