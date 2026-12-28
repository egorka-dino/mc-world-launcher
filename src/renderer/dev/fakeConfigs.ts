import type { ConfigDocument, ConfigField, ConfigTarget } from '@shared/configs'
import { formatByName } from '@shared/configs'
import { actualFormat, checkConfig } from '@shared/configText'
import { publicError } from '@shared/errors'
import type { IpcResult, LauncherBridge } from '@shared/ipc'

interface FakeFile { text: string; previous?: string; owner: string | null; title?: string; fields?: ConfigField[] }
const fields: ConfigField[] = [
  { key: 'enabled', type: 'boolean', label: 'Включён', default: true },
  { key: 'language', type: 'enum', label: 'Язык', options: ['ru', 'en'], default: 'ru' },
  { key: 'limits.radius', type: 'integer', label: 'Размер', help: 'Сколько чанков готовить заранее', min: 1, max: 500, default: 100 },
  { key: 'api.key', type: 'secret', label: 'Ключ' },
  { key: 'worlds', type: 'list', label: 'Миры' },
]
const chunky = `# Настройки Chunky
enabled: true
language: ru   # ru или en
limits:
  radius: 100
api:
  key: "sk-secret"
worlds:
  - world
  - world_nether
`
/** `pnpm dev:ui` stand-in for the settings files; the owners are those of `fakeFriends` and `fakeBridge`. */
const files = (target: ConfigTarget): Record<string, FakeFile> => target.kind === 'server'
  ? {
      'plugins/Chunky/config.yml': { text: chunky, owner: 'Chunky.jar', title: 'Настройки Chunky', fields },
      'plugins/VeinMiner/config.yml': { text: 'radius: 3\n', owner: 'VeinMiner.jar' },
      'plugins/VeinMiner/lang/ru.yml': { text: 'hello: Привет\n', owner: 'VeinMiner.jar' },
      'config/lithium.properties': { text: '# Lithium\nmixin.ai=true\n', owner: 'Lithium.jar' },
      'plugins/bStats/config.yml': { text: 'enabled: false\n', owner: null },
    }
  : {
      'config/sodium-options.json': { text: '{\n  "quality": {\n    "weather": "DEFAULT"\n  }\n}\n', owner: 'AANobbMI' },
      'config/fabric/indigo-renderer.properties': { text: 'ambient-occlusion=hybrid\n', owner: null },
    }

const ok = <T>(value: T): IpcResult<T> => ({ ok: true, value })
const fail = (code: Parameters<typeof publicError>[0], params?: Record<string, number>) => ({ ok: false as const, error: publicError(code, params) })
/** Any mark of the text does as a revision. */
const mark = (text: string): string => [...text].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) % 2 ** 32, 7).toString(16).padStart(64, '0')

export function createFakeConfigs(): LauncherBridge['configs'] & { outside(target: ConfigTarget, path: string, text: string): void } {
  const places = new Map<string, Record<string, FakeFile>>()
  const of = (target: ConfigTarget) => {
    const key = JSON.stringify(target)
    return places.get(key) ?? places.set(key, files(target)).get(key)!
  }
  const read = (target: ConfigTarget, path: string): IpcResult<ConfigDocument> => {
    const file = of(target)[path]
    if (!file) return fail('CONFIG_UNREADABLE')
    return ok({
      path, title: file.title ?? null, format: actualFormat(formatByName(path)!, file.text), text: file.text, revision: mark(file.text),
      previous: file.previous !== undefined && file.previous !== file.text, fields: file.fields ?? [],
    })
  }
  const write = (target: ConfigTarget, path: string, text: string) => {
    const file = of(target)[path]!
    if (text !== file.text) of(target)[path] = { ...file, text, previous: file.text }
    return read(target, path)
  }
  return {
    list: async (target) => ok(Object.entries(of(target)).map(([path, { owner, title }]) => ({ path, owner, title: title ?? null, exists: true }))),
    read: async (target, path) => read(target, path),
    save: async (target, path, revision, text, force) => {
      const now = read(target, path)
      if (!now.ok) return now
      if (now.value.revision !== revision) return fail('CONFIG_CHANGED')
      const problem = checkConfig(now.value.format, text)
      return problem && !force ? fail('CONFIG_BROKEN', { line: problem.line }) : write(target, path, text)
    },
    restore: async (target, path) => write(target, path, of(target)[path]!.previous!),
    outside: (target, path, text) => { of(target)[path]!.text = text },
  }
}
