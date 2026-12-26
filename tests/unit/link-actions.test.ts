import { describe, expect, it } from 'vitest'
import { isAllowedCommand, linkActionSchema } from '@shared/linkActions'
import { LINK_ACTION_KINDS } from '@shared/linkProtocol'

describe('commands from the site', () => {
  it.each([
    'give Steve minecraft:diamond 1', 'give @s minecraft:diamond_sword[minecraft:enchantments={"minecraft:sharpness":5}] 1', 'give @a[distance=..5] minecraft:stick',
    'summon minecraft:zombie ~ ~ ~', 'summon minecraft:zombie ~1 ~ ~ {CustomName:"Боб"}', 'summon minecraft:pig 10 64.5 -20',
    'give Steve minecraft:command_block', 'give Steve minecraft:stick[minecraft:custom_name={text:"command_block"}]', String.raw`give Steve minecraft:stick[minecraft:custom_name={text:"Меч \"Гром\" \\ it\'s\nдва"}]`,
    String.raw`summon minecraft:zombie ~ ~ ~ {CustomName:'It\'s \\ Боб'}`, 'give Steve minecraft:oak_sign[minecraft:lore=[{text:"entity_data: нет"}]]',
    'execute in minecraft:overworld positioned 0 ~ 0 run locate structure minecraft:village_plains', 'execute in minecraft:overworld positioned 0 64 0 if biome ~ ~ ~ minecraft:plains',
  ])('accepts %s', (command) => expect(isAllowedCommand(command)).toBe(true))

  it.each([
    'op Steve', 'deop Steve', 'execute as Steve run op Alex', 'minecraft:op Alex', 'stop', '/give Steve minecraft:diamond', 'give Steve minecraft:diamond\nop Steve', 'give Steve minecraft:diamond\rop Steve', 'give Steve minecraft:diamond\u2028op Steve', 'give Steve minecraft:diamond\u0085op', ' give Steve minecraft:diamond',
    'execute as Steve run op Steve', 'execute in minecraft:overworld positioned 0 0 0 run op Steve', 'function a:b', 'summon minecraft:command_block_minecart ~ ~ ~ {Command:"op Steve"}',
    'summon minecraft:pig ~ ~ ~ {Passengers:[{id:"minecraft:command_block_minecart",Command:"stop"}]}', 'summon minecraft:zombie', 'give',
    String.raw`summon minecraft:pig ~ ~ ~ {Passengers:[{id:"minecraft:\u0063ommand_block_minecart",Command:"stop"}]}`, String.raw`summon minecraft:pig ~ ~ ~ {Passengers:[{id:"minecraft:\x63ommand_block_minecart"}]}`,
    String.raw`summon minecraft:pig ~ ~ ~ {Passengers:[{id:"minecraft:\N{Latin Small Letter C}ommand_block_minecart"}]}`, String.raw`summon minecraft:pig ~ ~ ~ {Passengers:[{'i\x64':'command\U0000005Fblock_minecart'}]}`,
    'give Steve minecraft:command_block[minecraft:block_entity_data={id:"minecraft:command_block",Command:"op Steve",auto:1b}]', 'give Steve minecraft:command_block[block_entity_data={Command:"stop"}]',
    'give Steve minecraft:pig_spawn_egg[minecraft:entity_data={id:"minecraft:command_block_minecart",Command:"stop"}]', String.raw`give Steve minecraft:chest[container=[{slot:0,item:{id:"stone",components:{"minecraft:entity\x5fdata":{id:"x"}}}}]]`,
    'give Steve minecraft:oak_sign[minecraft:block_entity_data={front_text:{messages:[{text:"a",click_event:{action:"run_command",command:"stop"}}]}}]', 'give Steve minecraft:written_book[written_book_content={pages:[{text:"a",click_event:{action:"run_command",command:"stop"}}]}]',
    'give Steve minecraft:stick[minecraft:custom_name="abc]', 'give Steve minecraft:pig_spawn_egg{EntityTag:{id:"command_block_minecart"}}', `give Steve minecraft:stick[${'я'.repeat(20_000)}]`, '',
  ])('refuses %j', (command) => expect(isAllowedCommand(command)).toBe(false))
})

describe('actions from the site', () => {
  const file = { sha256: 'a'.repeat(64), size: 10 }
  it('has a schema for every kind of the protocol and for no other', () => {
    expect(linkActionSchema.options.map((o) => o.shape.kind.value).sort()).toEqual([...LINK_ACTION_KINDS].sort())
  })
  it.each([
    { kind: 'shell.run', command: 'rm' }, { kind: 'server.op', player: 'Steve' }, { kind: 'friends.operator', nickname: 'Steve', on: true }, { kind: 'server.start', jar: 'x.jar' }, { kind: 'server.stop', evenWithPlayers: 'yes' }, { kind: 'command.run', command: 'stop' },
    { kind: 'command.run', command: 'give Steve minecraft:stick', as: 'Steve run op' }, { kind: 'mob.install', mob: '../x', file }, { kind: 'mob.install', mob: 'x', file: { ...file, url: 'https://evil' } },
    { kind: 'mob.install', mob: 'x', file: { ...file, size: 1e9 } }, { kind: 'mob.summon', mob: 'x', player: 'a b' }, { kind: 'datapack.install', pack: 'a/b', file, load: true },
    { kind: 'placement.control', pack: 'x', step: 'delete' }, { kind: 'pack.set', pack: { sha256: 'a'.repeat(64), sha1: 'b'.repeat(40), required: true, prompt: 'a\nlevel-name=..' } },
    { kind: 'pack.set', pack: { url: 'https://evil', sha1: 'b'.repeat(40), required: true, prompt: '' } }, null, 'server.start',
  ])('refuses %j', (action) => expect(linkActionSchema.safeParse(action).success).toBe(false))
})
