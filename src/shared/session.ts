export interface WorldAccount {
  id: string
  nickname: string | null
  displayName: string
  avatarUrl: string | null
  needsLogin: boolean
  /** Refresh could have been consumed during an outage. Launch with the saved nickname until sign-in. */
  offlineFallback?: boolean
}

/** Public session data for the player picker and Minecraft launch UI. */
export interface SessionSummary {
  /** The saved nickname, or `null` when none is set / the saved one is invalid. */
  nickname: string | null
  /** Offline UUID derived from the nickname (UUID v3 of `OfflinePlayer:<name>`), `null` without a nickname. */
  uuid: string | null
  accounts?: WorldAccount[]
  activeAccountId?: string | null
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
