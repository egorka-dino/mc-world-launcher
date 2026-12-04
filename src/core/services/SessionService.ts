import { LauncherError } from '@shared/errors'
import type { Unsubscribe } from '@shared/ipc'
import type { LaunchSession, SessionSummary } from '@shared/session'
import { usernameSchema } from '@shared/settings'
import { offlineUuid } from '../offlineUuid'
import type { ProfileService, SessionService } from './types'

/** Offline servers and single player do not validate the token. It is a fixed placeholder, not a secret, and is never stored. */
export const OFFLINE_ACCESS_TOKEN = 'offline-placeholder-token'

/** Offline-only session derived from the saved nickname (ARCHITECTURE §6.1). No network, no sign-in, no secrets. */
export class SessionServiceImpl implements SessionService {
  private readonly listeners = new Set<(s: SessionSummary) => void>()

  constructor(private readonly profile: ProfileService) {}

  get(): SessionSummary {
    const name = this.profile.get().username
    return usernameSchema.safeParse(name).success ? { nickname: name, uuid: offlineUuid(name) } : { nickname: null, uuid: null }
  }

  setNickname(name: string): SessionSummary {
    if (!usernameSchema.safeParse(name).success) throw new LauncherError('NICKNAME_INVALID')
    this.profile.setUsername(name)
    const session = this.get()
    for (const cb of [...this.listeners]) cb(session)
    return session
  }

  launchSession(): LaunchSession {
    const { nickname, uuid } = this.get()
    if (nickname === null || uuid === null) throw new LauncherError('NICKNAME_REQUIRED')
    return { name: nickname, uuid, accessToken: OFFLINE_ACCESS_TOKEN, userType: 'legacy' }
  }

  onChange(cb: (session: SessionSummary) => void): Unsubscribe {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
}
