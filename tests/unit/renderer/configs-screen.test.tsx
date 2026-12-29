// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ConfigTarget } from '../../../src/shared/configs'
import { parseField } from '../../../src/renderer/components/config/ConfigForm'
import { createFakeBridge } from '../../../src/renderer/dev/fakeBridge'
import { createFakeConfigs } from '../../../src/renderer/dev/fakeConfigs'
import { createFakeFriends } from '../../../src/renderer/dev/fakeFriends'
import { CatalogScreen } from '../../../src/renderer/screens/CatalogScreen'
import ConfigsScreen from '../../../src/renderer/screens/ConfigsScreen'
import { FriendsScreen } from '../../../src/renderer/screens/FriendsScreen'
import { EditorView } from '@codemirror/view'

beforeAll(() => {
  // jsdom measures nothing, and its dialogs do not open.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true }
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false }
})
afterEach(cleanup)

let server = 0
/** Another server every time: what is not saved is remembered by its place. */
function open(owner: { key: string; title: string } | null, target: ConfigTarget = { kind: 'server', id: `srv-${++server}` }) {
  const configs = createFakeConfigs(), save = vi.spyOn(configs, 'save'), onBack = vi.fn(), onOthers = vi.fn()
  const view = <ConfigsScreen bridge={configs} target={target} owner={owner} empty="Пока пусто" saved="Сохранено" onOthers={onOthers} onBack={onBack} />
  render(view)
  return { configs, save, onBack, onOthers, target, again: () => { cleanup(); render(view) } }
}
const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>('button', { name })
const editor = async () => {
  await waitFor(() => expect(document.querySelector('.cm-editor')).toBeTruthy())
  return EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!
}
const type = (view: EditorView, text: string) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
const CHUNKY = { key: 'Chunky.jar', title: 'Chunky' }, CHUNKY_FILE = 'plugins/Chunky/config.yml', VEIN = { key: 'VeinMiner.jar', title: 'VeinMiner' }

describe('the simple form', () => {
  it('changes one value, leaves the comments, and hides the secret in both looks', async () => {
    const { save } = open(CHUNKY)
    const key = await screen.findByLabelText<HTMLInputElement>('Ключ')
    expect([key.type, key.value]).toEqual(['password', 'sk-secret'])
    const radius = screen.getByLabelText<HTMLInputElement>('Размер')
    await userEvent.clear(radius)
    expect(screen.getByRole('alert').textContent).toBe('Здесь нужно число')
    await userEvent.type(radius, '900')
    expect(screen.getByRole('alert').textContent).toBe('Не больше 500')
    await userEvent.clear(radius)
    await userEvent.type(radius, '250')
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.click(screen.getByLabelText('Включён'))
    await userEvent.selectOptions(screen.getByLabelText('Язык'), 'en')
    await userEvent.type(screen.getByLabelText('Миры'), '\nworld_the_end')
    await userEvent.click(await button('Сохранить'))
    const text = save.mock.calls[0]![3]
    expect(text).toContain('# Настройки Chunky\nenabled: false\nlanguage: en   # ru или en\nlimits:\n  radius: 250\n')
    expect(text).toContain('world_the_end')
    await userEvent.click(await button('Файл'))
    await editor()
    expect(document.querySelector('.cm-secret')?.textContent).toBe('"sk-secret"')
  })

  it('understands what is typed', () => {
    const field = (type: 'number' | 'integer' | 'list' | 'enum', more = {}) => ({ key: 'a', type, label: 'А', ...more })
    expect(parseField(field('number'), ' 1,5 ', 1)).toEqual({ value: 1.5 })
    expect(parseField(field('integer'), '1.5', 1)).toEqual({ problem: 'Здесь нужно целое число' })
    expect(parseField(field('number', { min: 1 }), '0', 1)).toEqual({ problem: 'Не меньше 1' })
    expect(parseField(field('list'), '1\n\n2', [5])).toEqual({ value: [1, 2] })
    expect(parseField(field('list'), '1\n2', ['a'])).toEqual({ value: ['1', '2'] })
    expect(parseField(field('enum', { options: [1, 2] }), '2', 1)).toEqual({ value: 2 })
  })
})

describe('the file', () => {
  it('a list of files, saving, the previous version', async () => {
    const { onBack } = open(VEIN)
    await userEvent.click(await button(/config\.yml/))
    const view = await editor()
    expect((await button('Сохранить')).disabled).toBe(true)
    type(view, 'radius: 5\n')
    await waitFor(async () => expect((await button('Сохранить')).disabled).toBe(false))
    await userEvent.click(await button('Сохранить'))
    await userEvent.click(await button('Вернуть прежнюю версию'))
    await waitFor(() => expect(view.state.doc.toString()).toBe('radius: 3\n'))
    expect(screen.getByText('Прежняя версия вернулась')).toBeTruthy()
    // Coming back is one more change of the text, and it can be undone.
    await userEvent.click(await button('Отменить'))
    expect(view.state.doc.toString()).toBe('radius: 5\n')
    await userEvent.click(await button('Вернуть'))
    await userEvent.click(await button('Назад'))
    expect(await button(/ru\.yml/)).toBeTruthy()
    await userEvent.click(await button('Назад'))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('a mistake is shown with its line and saved only on purpose', async () => {
    const { save, configs, target } = open({ key: 'Lithium.jar', title: 'Lithium' })
    type(await editor(), '# x\na=\\u12\n')
    expect(await button('Ошибка в строке 2')).toBeTruthy()
    await userEvent.click(await button('Сохранить'))
    expect((await screen.findByRole('alert')).textContent).toContain('Ошибка в строке 2')
    await userEvent.click(await button('Всё равно сохранить'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(save.mock.calls.map((call) => call[4])).toEqual([false, true])
    expect(await configs.read(target, 'config/lithium.properties')).toMatchObject({ value: { text: '# x\na=\\u12\n' } })
  })

  it('what another program has written is not lost, and neither are the words of the player', async () => {
    const { configs, target } = open({ key: 'Lithium.jar', title: 'Lithium' })
    const view = await editor()
    type(view, 'mine=1\n')
    configs.outside(target, 'config/lithium.properties', 'other=1\n')
    await userEvent.click(await button('Сохранить'))
    expect((await screen.findByRole('alert')).textContent).toContain('Файл уже изменился')
    await userEvent.click(await button('Открыть новую версию'))
    await waitFor(() => expect(view.state.doc.toString()).toBe('other=1\n'))
    await userEvent.click(await button('Отменить'))
    expect(view.state.doc.toString()).toBe('mine=1\n')
    await userEvent.click(await button('Сохранить'))
    await waitFor(async () => expect(await configs.read(target, 'config/lithium.properties')).toMatchObject({ value: { text: 'mine=1\n' } }))
  })

  it('asks before leaving, and remembers the words when another page was opened', async () => {
    const { onBack, again, save } = open({ key: 'Lithium.jar', title: 'Lithium' })
    type(await editor(), 'a=1\n')
    again()
    await waitFor(async () => expect((await editor()).state.doc.toString()).toBe('a=1\n'))
    await userEvent.click(await button('Назад'))
    expect(onBack).not.toHaveBeenCalled()
    await userEvent.click(await button('Не сохранять'))
    expect([onBack.mock.calls.length, save.mock.calls.length]).toEqual([1, 0])
    again()
    await waitFor(async () => expect((await editor()).state.doc.toString()).toContain('mixin.ai'))
  })

  it('nothing yet: says when it comes and leads to the files without an owner', async () => {
    const { onOthers } = open({ key: 'New.jar', title: 'Новый' })
    expect(await screen.findByText('Пока пусто')).toBeTruthy()
    await userEvent.click(await button('Другие настройки'))
    expect(onOthers).toHaveBeenCalledTimes(1)
  })
})

describe('the ways to the settings', () => {
  it('from a plugin of an own server and back', async () => {
    const { friends } = createFakeFriends('running'), state = await friends.state()
    if (!state.ok) throw new Error('no state')
    render(<FriendsScreen bridge={{ ...createFakeBridge().bridge, friends }} friends={state.value} gameLocked={false} onNeedNickname={() => undefined} />)
    await userEvent.click(await button('Плагины · 5'))
    await screen.findByRole('list', { name: 'Установленные' })
    // Nothing to change in what the launcher installs.
    expect(screen.queryByRole('button', { name: 'Настройки BetterMob' })).toBeNull()
    await userEvent.click(await button('Настройки Chunky'))
    expect(await screen.findByRole('heading', { name: 'Настройки Chunky' })).toBeTruthy()
    expect(screen.getByText(CHUNKY_FILE)).toBeTruthy()
    await userEvent.click(await button('Назад'))
    await userEvent.click(await button('Другие настройки'))
    expect(await screen.findByText('plugins/bStats/config.yml')).toBeTruthy()
  })

  it('from an installed mod of the game', async () => {
    const { bridge } = createFakeBridge()
    await bridge.mods.change({ kind: 'mod', version: '26.3', id: 'AANobbMI', action: 'install' })
    render(<CatalogScreen bridge={bridge.mods} configsBridge={bridge.configs} version="26.3" locked={false} />)
    await userEvent.click(await button('Установленные'))
    await userEvent.click(await button(/^Настройки /))
    expect(await screen.findByText('config/sodium-options.json')).toBeTruthy()
  })
})
