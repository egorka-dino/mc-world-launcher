/**
 * Offline-only session (ARCHITECTURE §6.1; the owner's decision 2026-12-04). There is no sign-in, no ownership check
 * and no secret: the session is derived from the nickname.
 */
export interface SessionSummary {
  /** The saved nickname, or `null` when none is set / the saved one is invalid. */
  nickname: string | null
  /** Offline UUID derived from the nickname (UUID v3 of `OfflinePlayer:<name>`), `null` without a nickname. */
  uuid: string | null
}

export interface LaunchSession {
  name: string
  uuid: string
  /** Fixed placeholder; offline servers and single player do not validate it. Not a secret, never stored. */
  accessToken: string
  /** The `user_type` game argument for offline sessions (decided by the S01 spike, see docs/SPIKE.md). */
  userType: 'legacy' | 'mojang'
}

export interface Profile {
  /** Empty string = no nickname yet. */
  username: string
}
