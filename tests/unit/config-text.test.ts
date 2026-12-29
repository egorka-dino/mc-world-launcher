import { describe, expect, it } from 'vitest'
import { configPathSchema } from '../../src/shared/configs'
import type { ConfigField, ConfigFormat } from '../../src/shared/configs'
import { actualFormat, checkConfig, readValues, setValue, valuePlaces } from '../../src/shared/configText'
import type { ConfigValue } from '../../src/shared/configText'

const YAML = `# Главное
prefix: '&a[Мир]'   # цвет
limits:
  # сколько в день
  dailyUsd: 1.0
  names:
    - alex
    - steve
  empty:
enabled: true

last: "x"
`
const JSON5_TEXT = `{
  // подсказка
  name: 'Мир', /* и ещё */
  limits: { daily: 1 },
  list: [
    "a",
    "b",
  ],
}
`
const TOML = `# сверху
name = "Мир" # имя
[limits]
# в день
dailyUsd = 1.0
hosts = ["a", 'b#c']

[limits.deep]
on = false
[[many]]
id = 1
`
const HOCON = `# BlueMap
accept-download: false
webserver {
  // порт
  port = 8100
  hosts = ["a", "b"]
}
webserver.name = Мой сервер # как есть
include "other.conf"
path = \${?HOME}"/x"
`
const PROPERTIES = `#Настройки
motd = Привет
view.distance: 10
long=a\\
   b
flag
`
const change = (format: ConfigFormat, text: string, key: string, value: ConfigValue, type: ConfigField['type'] = 'string') => setValue(format, text, { key, type }, value)

describe('the broken line', () => {
  it.each<[string, ConfigFormat, string, number | null]>([
    ['yaml', 'yaml', YAML, null],
    ['yaml with a tab', 'yaml', 'a:\n  b: 1\n\tc: 2\n', 3],
    ['yaml with an open quote', 'yaml', 'a: 1\nb: "x\nc: 2\n', 2],
    ['yaml of Bukkit', 'yaml', 'a: 1\na: 2\nloc:\n  ==: org.bukkit.Location\n  x: 1\n', null],
    ['yaml with two documents', 'yaml', 'a: 1\n---\nb: 2\n', null],
    ['empty yaml', 'yaml', '', null],
    ['json', 'json', '{\n  "a": [1, 2]\n}', null],
    ['json with a comment', 'json', '{\n  // x\n  "a": 1\n}', null],
    ['json with a comma too many', 'json', '{\n  "a": 1,\n}', 3],
    ['json without a comma', 'json', '{\n  "a": 1\n  "b": 2\n}', 3],
    ['empty json', 'json', '', 1],
    ['json5', 'json5', JSON5_TEXT, null],
    ['json5 without a colon', 'json5', '{\n  a: 1,\n  b 2\n}', 3],
    ['toml', 'toml', TOML, null],
    ['toml without quotes', 'toml', 'a = 1\nb = два\n', 2],
    ['hocon', 'hocon', HOCON, null],
    ['hocon with an open bracket', 'hocon', 'a = 1\nb {\n  c = 2\n', 2],
    ['hocon with a bracket too many', 'hocon', 'a = 1\n}\n', 2],
    ['hocon with an open quote', 'hocon', 'a = 1\nb = "x\nc = 2\n', 2],
    ['hocon without a value', 'hocon', 'a = 1\nb\nc = 2\n', 2],
    ['hocon with a link without quotes', 'hocon', 'a = https://x.y\n', 1],
    ['hocon with a text of many lines', 'hocon', 'a = """x\n } " y"""\nb = [\n 1\n 2\n]', null],
    ['properties', 'properties', PROPERTIES, null],
    ['properties with a bad letter', 'properties', '# \\u12\na=1\nb=\\u12\n', 3],
  ])('%s', (_name, format, text, line) => {
    expect(checkConfig(format, text)).toEqual(line === null ? null : { line })
  })

  it('never loops or throws on rubbish', () => {
    for (const format of ['yaml', 'json', 'json5', 'toml', 'hocon', 'properties'] as const) {
      for (const text of ['{', '[', '}', '"', "'", '\\', '=', ':', '{a', '{a:', '[1,', '${', '"""', '/*', '#', '[[', 'a = [', '{'.repeat(5000), '['.repeat(5000), '\u0001']) {
        checkConfig(format, text)
        readValues(format, text, ['a'])
        change(format, text, 'a', 1, 'integer')
        valuePlaces(format, text, ['a'])
      }
    }
  })

  it('a `.json` that already has more than JSON is held to its own rules', () => {
    expect([actualFormat('json', '{"a": 1}'), actualFormat('json', "{a: 'x',}"), actualFormat('json', '{'), actualFormat('toml', 'x')]).toEqual(['json', 'json5', 'json', 'toml'])
  })
})

describe('a value changes in its place', () => {
  it.each<[string, ConfigFormat, string, string, ConfigValue, string, string]>([
    ['yaml number', 'yaml', YAML, 'limits.dailyUsd', 2.5, 'dailyUsd: 1.0', 'dailyUsd: 2.5'],
    ['yaml text keeps its quotes', 'yaml', YAML, 'prefix', "it's", "'&a[Мир]'", "'it''s'"],
    ['yaml boolean', 'yaml', YAML, 'enabled', false, 'enabled: true', 'enabled: false'],
    ['yaml list', 'yaml', YAML, 'limits.names', ['alex', 'yes', 'bob'], '- alex\n    - steve', '- "alex"\n    - "yes"\n    - "bob"'],
    ['yaml list without items', 'yaml', YAML, 'limits.names', [], '- alex\n    - steve', '[]'],
    ['yaml key without a value', 'yaml', YAML, 'limits.empty', 'a: b', 'empty:', 'empty: "a: b"'],
    ['json5', 'json5', JSON5_TEXT, 'name', 'Дом "1"', "'Мир'", '"Дом \\"1\\""'],
    ['json5 inside', 'json5', JSON5_TEXT, 'limits.daily', 3, 'daily: 1', 'daily: 3'],
    ['json5 list', 'json5', JSON5_TEXT, 'list', ['c'], '[\n    "a",\n    "b",\n  ]', '[\n    "c"\n  ]'],
    ['toml keeps the point', 'toml', TOML, 'limits.dailyUsd', 2, 'dailyUsd = 1.0', 'dailyUsd = 2.0'],
    ['toml with a comment', 'toml', TOML, 'name', 'Дом', '"Мир" # имя', '"Дом" # имя'],
    ['toml list', 'toml', TOML, 'limits.hosts', ['x'], `["a", 'b#c']`, '["x"]'],
    ['toml in a table in a table', 'toml', TOML, 'limits.deep.on', true, 'on = false', 'on = true'],
    ['hocon', 'hocon', HOCON, 'webserver.port', 80, 'port = 8100', 'port = 80'],
    ['hocon with dots', 'hocon', HOCON, 'webserver.name', 'a:b', 'Мой сервер #', '"a:b" #'],
    ['properties', 'properties', PROPERTIES, 'view.distance', 12, ': 10', ': 12'],
    ['properties in other letters', 'properties', PROPERTIES, 'motd', 'Да\\', 'Привет', '\\u0414\\u0430\\\\'],
    ['properties on two lines', 'properties', PROPERTIES, 'long', 'c', 'a\\\n   b', 'c'],
  ])('%s', (_name, format, text, key, value, was, now) => {
    expect(text.split(was)).toHaveLength(2)
    expect(change(format, text, key, value)).toBe(text.replace(was, () => now))
  })

  it.each<[string, ConfigFormat, string, string, string]>([
    ['yaml, inside', 'yaml', YAML, 'limits.monthly', '  empty:\n  monthly: 5\nenabled'],
    ['yaml, new section', 'yaml', YAML, 'a.b', 'last: "x"\na:\n  b: 5\n'],
    ['yaml, after nothing', 'yaml', 'limits:\nb: 1\n', 'limits.day', 'limits:\n  day: 5\nb: 1\n'],
    ['yaml, empty file', 'yaml', '# пусто\n', 'a', '# пусто\na: 5\n'],
    ['json', 'json', '{\n  "a": 1 // да\n}\n', 'b', '{\n  "a": 1, // да\n  "b": 5\n}\n'],
    ['json, empty', 'json', '{}', 'a.b', '{ "a": { "b": 5 } }'],
    ['json, on one line', 'json', '{"a": 1}', 'b', '{"a": 1, "b": 5}'],
    ['json5, after a comma', 'json5', JSON5_TEXT, 'x', '  ],\n  "x": 5\n}'],
    ['toml, in a table', 'toml', TOML, 'limits.x', "'b#c']\nx = 5\n"],
    ['toml, at the top', 'toml', TOML, 'x', '# имя\nx = 5\n[limits]'],
    ['toml, new table', 'toml', TOML, 'new.x', 'id = 1\n\n[new]\nx = 5\n'],
    ['hocon', 'hocon', HOCON, 'webserver.x', '"b"]\n  x = 5\n}'],
    ['properties', 'properties', PROPERTIES, 'x', 'flag\nx=5\n'],
  ])('a new key: %s', (_name, format, text, key, part) => {
    const after = change(format, text, key, 5, 'integer')
    expect(after).toContain(part)
    expect(String(readValues(format, after!, [key])!.get(key))).toBe('5')
  })

  it('what cannot be changed without a loss is left to the hands', () => {
    // A comment inside a list, a section in place of a value, a value in place of a section, a table that is one of many, a broken file.
    expect(change('yaml', 'a:\n  - x # почему\n  - y\n', 'a', ['z'])).toBeNull()
    expect(change('json5', '{ a: [ 1, // x\n 2 ] }', 'a', ['z'])).toBeNull()
    expect(change('yaml', YAML, 'limits', 1)).toBeNull()
    expect(change('yaml', YAML, 'enabled.x', 1)).toBeNull()
    expect(change('toml', TOML, 'many.id', 2)).toBeNull()
    expect(change('json', '{', 'a', 1)).toBeNull()
    expect(change('yaml', 'a: &x 1\nb: *x\n', 'a', 2)).toBeNull()
  })

  it('reads the values, and only those that are there', () => {
    expect([...readValues('yaml', YAML, ['limits.dailyUsd', 'limits.names', 'no.such'])!]).toEqual([['limits.dailyUsd', 1], ['limits.names', ['alex', 'steve']]])
    expect(readValues('hocon', HOCON, ['webserver.name', 'webserver.port'])).toEqual(new Map<string, unknown>([['webserver.name', 'Мой сервер'], ['webserver.port', 8100]]))
    expect(readValues('properties', PROPERTIES, ['long', 'flag'])).toEqual(new Map([['long', 'ab'], ['flag', '']]))
    expect(readValues('json', '{', ['a'])).toBeNull()
  })
})

it('knows where a secret is written, in a broken file too', () => {
  const cut = (format: ConfigFormat, text: string, key: string) => valuePlaces(format, text, [key]).map(({ start, end }) => text.slice(start, end))
  expect(cut('yaml', 'ai:\n  key: sk-1 # x\n', 'ai.key')).toEqual(['sk-1'])
  expect(cut('json', '{"ai": {"key": "sk-1"}}', 'ai.key')).toEqual(['"sk-1"'])
  expect(cut('toml', '[ai]\nkey = "sk-1"\n', 'ai.key')).toEqual(['"sk-1"'])
  expect(cut('properties', 'ai.key=sk-1\n', 'ai.key')).toEqual(['sk-1'])
  expect(cut('yaml', 'ai:\n  key: "sk-1\n x', 'ai.key')).toEqual(['"sk-1'])
  expect(cut('json', '{"ai": {\n"key": "sk-1"', 'ai.key')).toEqual(['"sk-1"'])
})

it('a path cannot lead out of the folder of the settings', () => {
  for (const path of ['config/a.yml', 'plugins/My Plugin/lang/ru.yml', 'config/voicechat/voicechat-client.properties']) expect(configPathSchema.safeParse(path).success, path).toBe(true)
  for (const path of [
    'a.yml', '/etc/a.yml', 'config/../a.yml', 'config/./a.yml', 'config//a.yml', '../config/a.yml', 'config\\a.yml', 'config/..\\a.yml', 'C:/config/a.yml', 'config/C:/a.yml', 'config/a.yml/', 'mods/a.yml',
    'config/a.jar', 'config/a', 'config/.a.yml', 'config/con.yml', 'config/a.yml ', 'config/a\0.yml', 'config/a:b.yml', 'server.properties', `config/${'a/'.repeat(12)}a.yml`,
  ]) expect(configPathSchema.safeParse(path).success, path).toBe(false)
})
