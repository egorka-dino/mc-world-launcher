import { LauncherError } from '@shared/errors'
import type { Unsubscribe } from '@shared/ipc'
import type { LaunchSession, SessionSummary } from '@shared/session'
import { usernameSchema } from '@shared/settings'
import { offlineUuid } from '../offlineUuid'
import type { ProfileService, SessionService } from './types'
import type { McWorldAccounts } from './McWorldAccounts'

/** Offline servers and single player do not validate the token. It is a fixed placeholder, not a secret, and is never stored. */
export const OFFLINE_ACCESS_TOKEN = 'offline-placeholder-token'

export function offlineLaunchSession(name: string): LaunchSession {
  return { name, uuid: offlineUuid(name), accessToken: OFFLINE_ACCESS_TOKEN, userType: 'legacy' }
}

/** Minecraft identity always follows the current nickname (ARCHITECTURE §6.1). */
export class SessionServiceImpl implements SessionService {
  private readonly listeners = new Set<(s: SessionSummary) => void>()

  constructor(private readonly profile: ProfileService, readonly accounts?: McWorldAccounts) {}

  get(): SessionSummary {
    const accounts = this.accounts?.summaries()
    const activeAccountId = this.accounts?.selected ?? null
    const selected = accounts?.find(({ id }) => id === activeAccountId)
    const name = selected ? selected.nickname : this.profile.get().username
    const valid = usernameSchema.safeParse(name)
    const nickname = valid.success ? valid.data : null
    return {
      nickname, uuid: nickname === null ? null : offlineUuid(nickname),
      ...(accounts ? { accounts, activeAccountId } : {}),
    }
  }

  setNickname(name: string): SessionSummary {
    if (this.accounts?.selected) throw new LauncherError('ACCOUNT_NICKNAME_REQUIRED')
    if (!usernameSchema.safeParse(name).success) throw new LauncherError('NICKNAME_INVALID')
    this.profile.setUsername(name)
    return this.publish()
  }

  async launchSession(): Promise<LaunchSession> {
    const selected = this.accounts?.selected
    const nickname = selected
      ? (await this.accounts?.recheck(selected, true))?.profile.nickname
      : this.get().nickname
    if (!nickname) throw new LauncherError(selected ? 'ACCOUNT_NICKNAME_REQUIRED' : 'NICKNAME_REQUIRED')
    return offlineLaunchSession(nickname)
  }

  publish(): SessionSummary {
    const session = this.get()
    for (const cb of [...this.listeners]) cb(session)
    return session
  }

  onChange(cb: (session: SessionSummary) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
}
