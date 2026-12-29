import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createConfStore } from '../../src/adapters/store/confStore'
import { MemoryStore } from '../../src/adapters/store/memoryStore'
import { reportUpdateCheck } from '../../src/main/update/reportCheck'

const endpoint = 'https://mc-world.egorka.fun/api/launcher/update-check'
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

it('persists one UUID across concurrent calls and restarts, sending only the contract fields on all supported OSes', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'mcwl-update-report-'))
  try {
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }))
    const store = createConfStore({ cwd })
    const { signal } = new AbortController()
    await Promise.all([
      reportUpdateCheck(store, 'darwin', '1.6.0', signal, send),
      reportUpdateCheck(store, 'darwin', '1.6.0', signal, send),
    ])
    await reportUpdateCheck(createConfStore({ cwd }), 'win32', '1.7.0', signal, send)
    await reportUpdateCheck(createConfStore({ cwd }), 'linux', '1.7.0', signal, send)

    expect(send.mock.calls.map(([url, init]) => ({ url, method: init?.method, headers: init?.headers, redirect: init?.redirect })))
      .toEqual(Array.from({ length: 4 }, () => ({ url: endpoint, method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error' })))
    const payloads = send.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
    const installId = payloads[0].installId
    expect(installId).toMatch(uuidV4)
    expect(payloads).toEqual([
      { installId, version: '1.6.0', platform: 'macos' },
      { installId, version: '1.6.0', platform: 'macos' },
      { installId, version: '1.7.0', platform: 'windows' },
      { installId, version: '1.7.0', platform: 'linux' },
    ])
  } finally {
    rmSync(cwd, { force: true, recursive: true })
  }
})

it('aborts a stalled request after two seconds', async () => {
  const send = vi.fn<typeof fetch>(async (_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
  }))
  await expect(reportUpdateCheck(new MemoryStore(), 'darwin', '1.6.0', new AbortController().signal, send))
    .rejects.toMatchObject({ name: 'TimeoutError' })
})
