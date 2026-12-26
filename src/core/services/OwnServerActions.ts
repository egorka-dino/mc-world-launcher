import { randomBytes } from 'node:crypto'
import { mobsPossible, softwareOf } from '@shared/friends'
import { isLauncherError, toPublicError } from '@shared/errors'
import type { LinkAction, LinkActionOf } from '@shared/linkActions'
import type { LinkError, LinkResult } from '@shared/linkProtocol'
import type { Logger } from '../ports'
import type { FriendsService } from './FriendsService'
import { levelName } from './HostedServer'
import type { HostedServerController } from './HostedServer'
import type { CommandAnswer } from './ServerConsole'

/** The files of an own server the site may change: mobs and data packs, each checked before it is written. Paths are made here only. */
export interface OwnServerFiles {
  /** The mobs of the site on this server. */
  mobs(dir: string): Promise<{ id: string; name: string }[]>
  putMob(dir: string, mob: string, zip: Buffer): Promise<void>
  /** false — there was no such mob of the site. */
  removeMob(dir: string, mob: string): Promise<boolean>
  putDatapack(dir: string, level: string, pack: string, zip: Buffer): Promise<void>
  /** Waits up to `releaseMs` for a working server to let the file go (Windows). */
  removeDatapack(dir: string, level: string, pack: string, releaseMs?: number): Promise<boolean>
  datapackHash(dir: string, level: string, pack: string): Promise<string | null>
}

export interface OwnServerActionsDeps {
  friends: FriendsService
  server: HostedServerController
  files: OwnServerFiles
  /** A file the site prepared for the signed-in account, already checked by size and hash. */
  download(file: { sha256: string; size: number }): Promise<Buffer>
  /** The MC World site: resource packs are taken only from it. */
  siteOrigin: string
  logger: Logger
  /** Between two looks at a server that is reading its data packs. */
  pauseMs?: number
}

export class ActionRefused extends Error {
  constructor(readonly error: LinkError, readonly text?: string) { super(text ?? error) }
}

const said = (lines: string[]): string => lines.join('\n').slice(0, 1000)
/** `server.properties` escapes `:` and `=`; Java writes them so when the server saves the file. */
const unescape = (value: string): string => value.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1')
const escape = (value: string): string => value.replace(/\\/g, '\\\\')

export const packPath = (sha256: string): string => `/api/items/resource-packs/${sha256}.zip`

/** Performs the actions of the site on the player's own servers. The link gives them one after another. */
export class OwnServerActions {
  constructor(private readonly d: OwnServerActionsDeps) {}

  async perform(serverId: string, action: LinkAction): Promise<LinkResult> {
    try {
      return { ok: true, value: await this.act(serverId, action) }
    } catch (e) {
      if (e instanceof ActionRefused) return { ok: false, error: e.error, ...(e.text ? { message: e.text } : {}) }
      const error = toPublicError(e)
      this.d.logger.warn('an action of the site failed', { kind: action.kind, code: error.code, details: error.details })
      return { ok: false, error: isLauncherError(e) ? this.errorOf(e.code) : 'FAILED' }
    }
  }

  private errorOf(code: string): LinkError {
    if (code === 'ALREADY_RUNNING') return 'BUSY'
    if (code === 'INVALID_INPUT') return 'REFUSED'
    if (code === 'NICKNAME_REQUIRED' || code === 'FRIENDS_OFFLINE') return 'START_FAILED'
    return ['NETWORK_OFFLINE', 'DOWNLOAD_FAILED', 'CHECKSUM_MISMATCH', 'ACCOUNT_UNAVAILABLE', 'ACCOUNT_REAUTH_REQUIRED', 'CANCELLED'].includes(code) ? 'DOWNLOAD_FAILED' : 'FAILED'
  }

  private async act(id: string, action: LinkAction): Promise<Record<string, unknown>> {
    const dir = this.d.friends.serverDir(id), state = this.d.friends.state().servers.find((s) => s.id === id)
    if (!dir || !state) throw new ActionRefused('SERVER_UNKNOWN')
    const running = state.status === 'running'
    const console = this.d.server.console
    const mustRun = () => { if (!running) throw new ActionRefused('SERVER_STOPPED') }
    const canHaveMobs = () => { if (!mobsPossible(state.config)) throw new ActionRefused('MOBS_UNSUPPORTED') }
    const mustHaveMobs = () => { canHaveMobs(); if (!state.features.includes('mobs')) throw new ActionRefused('MOBS_OFF') }
    // The files of the server are being changed: only a question about it or a stop makes sense.
    if (this.d.friends.changing === id && !['mobs.enable', 'mobs.status', 'server.stop'].includes(action.kind)) throw new ActionRefused('BUSY')
    const mustPlay = async (player: string) => {
      const found = ((await console.list()) ?? []).find((name) => name.toLowerCase() === player.toLowerCase())
      if (!found) throw new ActionRefused('PLAYER_OFFLINE')
      return found
    }
    const level = async () => {
      const properties = await this.d.server.properties(dir)
      return levelName(new Map([['level-name', unescape(properties.get('level-name') ?? 'world')]]))
    }

    switch (action.kind) {
      case 'server.start':
        if (running || state.status === 'starting' || state.status === 'preparing') return {}
        if (state.status === 'stopping') throw new ActionRefused('BUSY')
        if (this.d.server.isActive() || this.d.friends.changing) throw new ActionRefused('OTHER_SERVER_RUNNING')
        await this.d.friends.startServer(id)
        return {}
      case 'server.stop':
        if (state.status === 'stopped' || state.status === 'error') return {}
        if (running) await this.nobodyPlays(action)
        await this.d.friends.stopServer(id)
        return {}
      case 'server.restart':
        mustRun()
        await this.nobodyPlays(action)
        await this.d.friends.stopServer(id)
        await this.d.friends.startServer(id)
        return {}

      case 'command.run': {
        mustRun()
        const as = action.as && await mustPlay(action.as), at = action.at && await mustPlay(action.at)
        return this.answer(await console.run(`${as ? `execute as ${as} run ` : ''}${at ? `execute at ${at} run ` : ''}${action.command}`))
      }

      case 'mobs.enable': {
        canHaveMobs()
        const now = this.d.friends.mobSupport(id)
        if (now.state !== 'off') return { ...now }
        if (!running && state.status !== 'stopped' && state.status !== 'error') throw new ActionRefused('BUSY')
        if (!running && (this.d.server.isActive() || this.d.friends.changing)) throw new ActionRefused('OTHER_SERVER_RUNNING')
        if (running) await this.nobodyPlays(action)
        return { ...this.d.friends.enableMobs(id, action.then, action.evenWithPlayers === true) }
      }
      case 'mobs.status':
        canHaveMobs()
        return { ...this.d.friends.mobSupport(id) }

      case 'mob.list':
        mustHaveMobs()
        return { mobs: await this.d.files.mobs(dir) }
      case 'mob.install': {
        mustHaveMobs()
        if (!running && state.status !== 'stopped' && state.status !== 'error') throw new ActionRefused('BUSY')
        await this.d.files.putMob(dir, action.mob, await this.d.download(action.file))
        if (running) await this.reloadMobs()
        return { running }
      }
      case 'mob.remove':
        mustHaveMobs()
        if (running) for (const mob of [action.mob, `${action.mob}_mate`, `${action.mob}_helper`]) await console.plain(`bettermob killall ${mob}`)
        if (!(await this.d.files.removeMob(dir, action.mob))) throw new ActionRefused('NOT_FOUND')
        if (running) await this.reloadMobs()
        return {}
      case 'mob.check': {
        mustHaveMobs()
        if (!running) return { phase: state.status === 'starting' || state.status === 'preparing' ? 'starting' : 'off' }
        await this.mobHere(dir, action.mob)
        let problems: number | null = null
        const answer = new RegExp(`(?:^|\\s)${action.mob} - \\d+ lines, (\\d+) problem`)
        await console.plain(`bettermob validate ${action.mob}`, (message) => {
          const found = answer.exec(message)
          if (found) problems = Number(found[1])
          return found !== null || /^Found no|^Unknown/.test(message)
        })
        return problems === null ? { phase: 'loading' } : problems ? { phase: 'loading', problems } : { phase: 'ready' }
      }
      case 'mob.summon': {
        mustHaveMobs()
        mustRun()
        await this.mobHere(dir, action.mob)
        const player = await mustPlay(action.player)
        let answer = ''
        await console.plain(`mcwmob ${action.mob} ${player}`, (message) => {
          answer = /^mcwmob (ok|unknown|offline|failed)$/.exec(message)?.[1] ?? ''
          return answer !== ''
        })
        if (answer === 'offline') throw new ActionRefused('PLAYER_OFFLINE')
        if (answer === 'unknown') throw new ActionRefused('NOT_FOUND')
        if (answer !== 'ok') throw new ActionRefused('COMMAND_FAILED')
        return {}
      }
      case 'mob.egg':
        mustHaveMobs()
        mustRun()
        await this.mobHere(dir, action.mob)
        await console.plain(`bettermob egg ${action.mob} ${await mustPlay(action.player)}`)
        return {}

      case 'datapack.install': {
        if (!running && state.status !== 'stopped' && state.status !== 'error') throw new ActionRefused('BUSY')
        await this.d.files.putDatapack(dir, await level(), action.pack, await this.d.download(action.file))
        if (!running || !action.load) return { running }
        // Paper 1.21.1 answers a plain `reload` with a question of its own; only Paper knows the name with the prefix.
        await console.plain(softwareOf(state) === 'paper' ? 'minecraft:reload' : 'reload')
        await console.plain(`datapack enable "file/${action.pack}.zip"`)
        return { running }
      }
      case 'datapack.remove': {
        const folder = await level()
        if (running) await console.plain(`datapack disable "file/${action.pack}.zip"`)
        return { removed: await this.d.files.removeDatapack(dir, folder, action.pack) }
      }
      case 'placement.report':
        mustRun()
        return this.report(action)
      case 'placement.control': {
        mustRun()
        const as = action.as && await mustPlay(action.as)
        await console.plain(`${as ? `execute as ${as} run ` : ''}function ${action.pack}:${action.step}`)
        return {}
      }

      case 'pack.state': {
        const properties = await this.d.server.properties(dir), folder = await level()
        const value = (key: string) => unescape(properties.get(key) ?? '')
        let prompt = value('resource-pack-prompt')
        try {
          const text: unknown = JSON.parse(prompt)
          if (typeof text === 'string') prompt = text
        } catch {
          // empty, or written by hand
        }
        return {
          level: folder,
          settings: { 'resource-pack': value('resource-pack'), 'resource-pack-sha1': value('resource-pack-sha1'), 'require-resource-pack': value('require-resource-pack') === 'true', 'resource-pack-prompt': prompt },
          datapack: await this.d.files.datapackHash(dir, folder, action.datapack),
        }
      }
      case 'pack.set': {
        const { pack } = action
        await this.d.server.writeProperties(dir, {
          'resource-pack': pack ? new URL(packPath(pack.sha256), this.d.siteOrigin).href : '',
          'resource-pack-sha1': pack?.sha1 ?? '',
          'require-resource-pack': String(pack?.required ?? false),
          'resource-pack-prompt': pack?.prompt ? escape(JSON.stringify(pack.prompt)) : '',
        })
        return {}
      }
    }
  }

  /** People play: they are asked about first. The server itself is asked, not the memory of the launcher. */
  private async nobodyPlays(action: LinkActionOf<'server.stop' | 'server.restart' | 'mobs.enable'>): Promise<void> {
    const players = (await this.d.server.console.list()) ?? this.d.server.state().players
    if (players.length && !action.evenWithPlayers) throw new ActionRefused('PLAYERS_ONLINE', players.join(', '))
  }

  private answer({ state, lines }: CommandAnswer): Record<string, unknown> {
    if (state === 'ok') return { lines: lines.slice(-5) }
    if (state === 'stopped') throw new ActionRefused('SERVER_STOPPED')
    throw new ActionRefused(state === 'timeout' ? 'FAILED' : 'COMMAND_FAILED', said(lines.slice(-3)))
  }

  private async mobHere(dir: string, mob: string): Promise<void> {
    if (!(await this.d.files.mobs(dir)).some((m) => m.id === mob)) throw new ActionRefused('NOT_FOUND')
  }

  private async reloadMobs(): Promise<void> {
    await this.d.server.console.plain('bettermodel reload')
    await this.d.server.console.plain('bettermob reload')
  }

  /** The pack of a building tells about its work in a storage of its own; the server may still be reading the pack. */
  private async report({ pack }: LinkActionOf<'placement.report'>): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt < 12; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, this.d.pauseMs ?? 1000))
      const probe = randomBytes(8).toString('hex'), start = `Storage ${pack}:report has the following contents: `
      await this.d.server.console.plain(`function ${pack}:report {probe:"${probe}"}`)
      let report: string | null = null
      const lines = await this.d.server.console.plain(`data get storage ${pack}:report`, (message) => {
        if (!message.startsWith(start)) return false
        report = message.slice(start.length)
        return true
      })
      if (lines === null) throw new ActionRefused('SERVER_STOPPED')
      if (report && (report as string).includes(probe)) return { report }
    }
    throw new ActionRefused('NOT_FOUND')
  }
}
