import { LauncherError, isLauncherError } from '@shared/errors'
import type { ExternalServersState } from '@shared/externalServers'
import type { FriendsState } from '@shared/friends'
import { joinKey } from '@shared/joinLinks'
import type { JoinLink } from '@shared/joinLinks'
import type { GameState } from '@shared/lifecycle'
import { serverAddress } from '@shared/servers'
import type { ServerListState } from '@shared/servers'
import type { Logger } from '../ports'

export interface JoinLinksDeps {
  game: { state(): GameState; playOnServer(id: string): Promise<void> }
  servers: { state(): ServerListState; refresh(): Promise<ServerListState> }
  friends: { state(): FriendsState; readonly gettingReady: boolean; addFriend(code: string): Promise<unknown>; playFriend(code: string): Promise<void>; playOwn(id: string): Promise<void> }
  external: { state(): ExternalServersState; sync(): Promise<void>; add(address: string): Promise<unknown>; play(address: string): Promise<void> }
  logger: Logger
}

/** A link to a server does what Play of that server does. The server is found first, or added to the list when the player does not have it yet. */
export class JoinLinks {
  /** The link the game is being started for, or was started for. */
  private latest: string | null = null
  private working = false

  constructor(private readonly d: JoinLinksDeps) {}

  /** The same link once more, while the launcher works on it or the game is open, changes nothing. */
  async play(link: JoinLink): Promise<void> {
    const key = joinKey(link)
    if (this.busy()) {
      if (key === this.latest) return
      throw new LauncherError('ALREADY_RUNNING')
    }
    this.working = true
    this.latest = key
    try {
      await this.start(link)
    } catch (e) {
      this.latest = null
      throw e
    } finally {
      this.working = false
    }
  }

  /** Checked before anything is added or downloaded: the files of an open game are not touched. */
  private busy(): boolean {
    const { game, servers, friends, external } = this.d, state = game.state()
    return this.working || friends.gettingReady || servers.state().join?.kind === 'waking' || external.state().servers.some((s) => s.joining) ||
      ['installing', 'launching', 'running', 'stopping'].includes(state.kind) || (state.kind === 'checking' && state.thenPlay)
  }

  private start(link: JoinLink): Promise<void> {
    this.d.logger.info('joining a server from a link', { kind: link.kind })
    if (link.kind === 'friend') return this.friend(link.code)
    return link.kind === 'world' ? this.world(link.id) : this.other(link.address)
  }

  private async friend(code: string): Promise<void> {
    const { friends } = this.d, own = friends.state().servers.find((s) => s.code === code)
    if (own) return friends.playOwn(own.id)
    // One that is in the list gets the version and the name of now.
    await friends.addFriend(code)
    await friends.playFriend(code)
  }

  private async world(id: string): Promise<void> {
    const { servers, game } = this.d, listed = () => servers.state().servers.some((s) => s.id === id)
    // Not loaded yet, or the server is newer than the list.
    if (!listed()) await servers.refresh()
    if (!listed()) throw new LauncherError(servers.state().failed ? 'FRIENDS_OFFLINE' : 'JOIN_LINK_INVALID')
    await game.playOnServer(id)
  }

  private async other(address: string): Promise<void> {
    const { servers, external, game } = this.d
    const ours = () => servers.state().servers.find((s) => serverAddress(s) === address)
    const known = () => external.state().servers.some((s) => s.address === address)
    let world = ours()
    if (!world && external.state().loading) await external.sync()
    if (!world && !known()) {
      try {
        await external.add(address)
      } catch (e) {
        // An address of MC World: the list with that server may not be here yet.
        if (!isLauncherError(e) || e.code !== 'SERVER_EXISTS') throw e
        if (!known()) await servers.refresh()
        world = ours()
        if (!world && !known()) throw new LauncherError(servers.state().failed ? 'FRIENDS_OFFLINE' : 'JOIN_LINK_INVALID')
      }
    }
    await (world ? game.playOnServer(world.id) : external.play(address))
  }
}
