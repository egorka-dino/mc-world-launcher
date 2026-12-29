import { randomUUID } from 'node:crypto'
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Screenshots } from '../../src/main/screenshots'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64')
const temporary: string[] = []

afterEach(async () => {
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mcwl-shots-')))
  temporary.push(root)
  let game = join(root, 'game')
  const folder = join(game, 'screenshots')
  const f = {
    thumbnail: vi.fn(() => 'data:image/png;base64,thumbnail'),
    validate: vi.fn(),
    copy: vi.fn<(_bytes: Buffer) => Promise<void>>(async () => undefined),
    shareTelegram: vi.fn(async () => 'shared' as const),
    openFolder: vi.fn<(_path: string) => Promise<void>>(async () => undefined),
    reveal: vi.fn(),
    trash: vi.fn(async (path: string) => rename(path, join(root, 'trashed.png'))),
  }
  const screenshots = new Screenshots(() => game, f)
  return { root, folder, f, screenshots, useGame: (path: string) => { game = path } }
}

describe('screenshots', () => {
  it('lists newest first without decoding, keeps IDs on refresh and picks up new files', async () => {
    const { screenshots, folder, f } = await fixture()
    await mkdir(folder, { recursive: true })
    const first = join(folder, '2026-10-19_22.25.01.png')
    await writeFile(first, png)
    await writeFile(join(folder, 'ignored.jpg'), png)
    await utimes(first, 0, 0)
    const [listed] = await screenshots.list()
    expect(listed).toEqual({ id: expect.any(String), takenAt: new Date(2026, 9, 19, 22, 25, 1).getTime() })
    expect(f.thumbnail).not.toHaveBeenCalled()
    const later = join(folder, 'imported.PNG')
    const date = new Date(2026, 10, 4)
    await writeFile(later, png)
    await utimes(later, date, date)
    const [newest, oldest] = await screenshots.list()
    expect(newest?.takenAt).toBe(date.getTime())
    expect(oldest).toEqual(listed)
    await Promise.all([screenshots.image(listed!.id, 'thumbnail'), screenshots.image(listed!.id, 'thumbnail')])
    await screenshots.image(listed!.id, 'thumbnail')
    expect(f.thumbnail).toHaveBeenCalledTimes(1)
    expect(f.validate).not.toHaveBeenCalled()
    expect(await screenshots.image(listed!.id, 'full')).toBe('data:image/png;base64,' + png.toString('base64'))
    await screenshots.copy(listed!.id)
    screenshots.reveal(listed!.id)
    expect(f.copy).toHaveBeenCalledWith(png)
    expect(f.reveal).toHaveBeenCalledWith(first)
  })

  it('creates a missing folder only for the open action and uses the new game folder immediately', async () => {
    const { root, folder, f, screenshots, useGame } = await fixture()
    expect(await screenshots.list()).toEqual([])
    await screenshots.openFolder()
    expect(f.openFolder).toHaveBeenCalledWith(folder)
    const name = 'same.png'
    await writeFile(join(folder, name), png)
    const [before] = await screenshots.list()
    const alternative = join(root, 'alternate')
    useGame(alternative)
    await expect(screenshots.image(before!.id, 'full')).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    expect(await screenshots.list()).toEqual([])
    await screenshots.openFolder()
    await writeFile(join(alternative, 'screenshots', name), png)
    const [after] = await screenshots.list()
    expect(after?.id).not.toBe(before?.id)
  })

  it('orders multiple captures from the same second by their Minecraft suffix', async () => {
    const { folder, f, screenshots } = await fixture()
    await screenshots.openFolder()
    const stem = '2026-10-19_22.25.01'
    const paths = ['', '_2', '_10'].map(suffix => join(folder, stem + suffix + '.png'))
    for (const path of paths) await writeFile(path, png)
    for (const item of await screenshots.list()) screenshots.reveal(item.id)
    expect(f.reveal.mock.calls.map(([path]) => path)).toEqual(paths.toReversed())
  })

  it('evicts the least recently used thumbnail when the cache reaches its byte limit', async () => {
    const { folder, f, screenshots } = await fixture()
    await screenshots.openFolder()
    f.thumbnail.mockReturnValue('x'.repeat(3 * 1024 * 1024))
    for (const name of ['a.png', 'b.png', 'c.png']) await writeFile(join(folder, name), png)
    const [a, b, c] = await screenshots.list()
    await screenshots.image(a!.id, 'thumbnail')
    await screenshots.image(b!.id, 'thumbnail')
    await screenshots.image(a!.id, 'thumbnail')
    await screenshots.image(c!.id, 'thumbnail')
    await screenshots.image(a!.id, 'thumbnail')
    expect(f.thumbnail).toHaveBeenCalledTimes(3)
    await screenshots.image(b!.id, 'thumbnail')
    expect(f.thumbnail).toHaveBeenCalledTimes(4)
  })

  it('rejects unknown IDs, hard links and replaced files before any native operation', async () => {
    const { root, folder, f, screenshots } = await fixture()
    await screenshots.openFolder()
    const outside = join(root, 'outside.png')
    const path = join(folder, 'valid.png')
    await writeFile(outside, png)
    await link(outside, join(folder, 'linked.png'))
    await writeFile(path, png)
    const [item, extra] = await screenshots.list()
    expect(extra).toBeUndefined()
    await expect(screenshots.copy(randomUUID())).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    await expect(screenshots.shareTelegram(randomUUID())).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    expect(f.shareTelegram).not.toHaveBeenCalled()
    await expect(screenshots.trash('../outside.png')).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    await screenshots.image(item!.id, 'thumbnail')
    await rm(path)
    await link(outside, path)
    await expect(screenshots.image(item!.id, 'thumbnail')).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    await expect(screenshots.trash(item!.id)).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    await expect(screenshots.shareTelegram(item!.id)).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    expect(f.copy).not.toHaveBeenCalled()
    expect(f.trash).not.toHaveBeenCalled()
    expect(f.shareTelegram).not.toHaveBeenCalled()
    expect(await readFile(outside)).toEqual(png)
  })

  it('refuses a redirected screenshots directory even with a previously valid ID', async () => {
    const { root, folder, f, screenshots } = await fixture()
    await screenshots.openFolder()
    await writeFile(join(folder, 'file.png'), png)
    const [item] = await screenshots.list()
    const moved = join(root, 'outside')
    await rename(folder, moved)
    await symlink(moved, folder, 'junction')
    await expect(screenshots.list()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    await expect(screenshots.openFolder()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    await expect(screenshots.trash(item!.id)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(f.trash).not.toHaveBeenCalled()
    expect(await readFile(join(moved, 'file.png'))).toEqual(png)
  })

  it.skipIf(process.platform === 'win32')('skips file symlinks and rejects a symlink inserted after listing', async () => {
    const { root, folder, f, screenshots } = await fixture()
    await screenshots.openFolder()
    const outside = join(root, 'outside.png')
    const path = join(folder, 'valid.png')
    await writeFile(outside, png)
    await symlink(outside, join(folder, 'link.png'))
    await writeFile(path, png)
    const listed = await screenshots.list()
    expect(listed).toHaveLength(1)
    await rm(path)
    await symlink(outside, path)
    await expect(screenshots.image(listed[0]!.id, 'full')).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    expect(f.validate).not.toHaveBeenCalled()
  })

  it('rejects malformed or incomplete PNGs before decoding and refreshes the ID once a write finishes', async () => {
    const { folder, f, screenshots } = await fixture()
    await screenshots.openFolder()
    await writeFile(join(folder, 'broken.png'), Buffer.alloc(60))
    const path = join(folder, 'partial.png')
    await writeFile(path, png.subarray(0, -12))
    for (const item of await screenshots.list()) {
      await expect(screenshots.image(item.id, 'thumbnail')).rejects.toMatchObject({ code: 'SCREENSHOT_UNREADABLE' })
      await expect(screenshots.copy(item.id)).rejects.toMatchObject({ code: 'SCREENSHOT_UNREADABLE' })
    }
    expect(f.thumbnail).not.toHaveBeenCalled()
    expect(f.copy).not.toHaveBeenCalled()
    await writeFile(path, png)
    const [finished] = await screenshots.list()
    await expect(screenshots.image(finished!.id, 'full')).resolves.toMatch(/^data:image\/png;base64,/)
  })

  it('keeps the file after a failed trash action and invalidates the ID only after success', async () => {
    const { root, folder, f, screenshots } = await fixture()
    await screenshots.openFolder()
    const path = join(folder, '2026-10-19_22.25.01.png')
    await writeFile(path, png)
    const [item] = await screenshots.list()
    f.trash.mockRejectedValueOnce(new Error('Recycle Bin unavailable'))
    await expect(screenshots.trash(item!.id)).rejects.toThrow('Recycle Bin unavailable')
    expect(await readFile(path)).toEqual(png)
    expect(await screenshots.list()).toEqual([item])
    await screenshots.trash(item!.id)
    expect(f.trash).toHaveBeenLastCalledWith(path)
    expect(await readFile(join(root, 'trashed.png'))).toEqual(png)
    await expect(screenshots.copy(item!.id)).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    expect(await screenshots.list()).toEqual([])
  })

  // macOS records "last used" in the file's attributes when another app opens it. Only ctime moves.
  async function touchMetadata(path: string) {
    const before = (await stat(path)).ctimeMs
    do {
      await new Promise(done => setTimeout(done, 10))
      await chmod(path, 0o444)
      await chmod(path, 0o644)
    } while ((await stat(path)).ctimeMs === before)
  }

  it('keeps every action working after sharing changes only the file metadata', async () => {
    const { root, folder, f, screenshots } = await fixture()
    await screenshots.openFolder()
    const path = join(folder, '2026-12-13_20.15.13.png')
    await writeFile(path, png)
    const [item] = await screenshots.list()
    await screenshots.image(item!.id, 'full')
    f.shareTelegram.mockImplementation(async () => {
      await touchMetadata(path)
      return 'shared' as const
    })
    await screenshots.shareTelegram(item!.id)
    await screenshots.copy(item!.id)
    screenshots.reveal(item!.id)
    await screenshots.shareTelegram(item!.id)
    expect(await screenshots.list()).toEqual([item])
    await screenshots.trash(item!.id)
    expect(f.copy).toHaveBeenCalledWith(png)
    expect(f.reveal).toHaveBeenCalledWith(path)
    expect(await readFile(join(root, 'trashed.png'))).toEqual(png)
  })

  it.each(['rewritten', 'deleted'])('refuses a screenshot that was %s after listing', async change => {
    const { folder, f, screenshots } = await fixture()
    await screenshots.openFolder()
    const path = join(folder, 'file.png')
    await writeFile(path, png)
    await utimes(path, 0, 0)
    const [item] = await screenshots.list()
    if (change === 'deleted') await rm(path)
    else await writeFile(path, Buffer.alloc(png.length))
    for (const action of [
      () => screenshots.copy(item!.id),
      async () => screenshots.reveal(item!.id),
      () => screenshots.shareTelegram(item!.id),
      () => screenshots.trash(item!.id),
    ]) await expect(action()).rejects.toMatchObject({ code: 'SCREENSHOT_MISSING' })
    expect(f.trash).not.toHaveBeenCalled()
  })
})
