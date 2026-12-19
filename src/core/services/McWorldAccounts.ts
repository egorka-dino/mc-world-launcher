import { randomUUID } from 'node:crypto'
import { REQUEST_NOT_SENT } from '../ports'
import type { AccountProfile, AccountTokens, McWorldAccountApi, McWorldAccountStore, SavedAccounts, StoredAccount } from '../ports'
import { isLauncherError, LauncherError } from '@shared/errors'
import type { WorldAccount } from '@shared/session'
import { SERVER_STATUS_INTERVAL_MS } from '@shared/servers'

const REFRESH_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000
const WARDROBE_SCOPE = 'launcher:wardrobe'
const WARDROBE_SCOPES = `launcher:profile ${WARDROBE_SCOPE}`
type PlayerNames = Record<string, string[]>

interface Access {
  token: string
  expiresAt: number
}

export class McWorldAccounts {
  private saved: SavedAccounts
  private readonly access = new Map<string, Access>()
  private readonly refreshing = new Map<string, Promise<Access>>()
  private readonly closing = new Set<string>()
  private login: AbortController | undefined
  private playerPoll: { id: string; names: Promise<PlayerNames> } | undefined
  private playerPollPending = false
  private playerPollAfter = 0

  constructor(
    private readonly store: McWorldAccountStore,
    private readonly api: McWorldAccountApi,
    private readonly changed: () => void,
    private readonly now = Date.now,
  ) {
    this.saved = store.read()
  }

  get selected(): string | null { return this.saved.selected }

  async restoreAccountKeys(): Promise<void> {
    const records = new Map<string, StoredAccount>()
    const dropped: StoredAccount[] = []
    let selectedKey: string | undefined
    let migrated = false
    for (const saved of this.saved.accounts) {
      let account = saved
      if (!saved.accountKey && saved.encryptedRefreshToken !== null) {
        const token = await this.store.decrypt(saved).catch(() => null)
        const accountKey = token === null ? null : this.api.accountKey(token)
        if (accountKey !== null) {
          account = { ...saved, accountKey }
          migrated = true
        }
      }

      const key = account.accountKey ?? account.id
      if (account.id === this.selected) selectedKey = key
      const existing = records.get(key)
      if (!existing) {
        records.set(key, account)
        continue
      }
      migrated = true
      const usable = !this.needsLogin(account)
      const existingUsable = !this.needsLogin(existing)
      const keepNew = usable === existingUsable ? account.refreshExpiresAt >= existing.refreshExpiresAt : usable
      if (keepNew) records.set(key, account)
      dropped.push(keepNew ? existing : account)
    }
    if (migrated) {
      const selected = selectedKey === undefined ? null : records.get(selectedKey)!.id
      this.commit({ selected, accounts: [...records.values()] }, false)
    }
    // End the superseded grants on the site too, so they do not linger until expiry.
    for (const account of dropped) {
      if (account.encryptedRefreshToken === null) continue
      void this.store.decrypt(account).then((token) => this.api.revoke(token)).catch(() => undefined)
    }
  }

  summaries(): WorldAccount[] {
    return this.saved.accounts.map((account) => ({
      id: account.id, nickname: account.profile.nickname, displayName: account.profile.displayName,
      avatarUrl: account.profile.avatarUrl, needsLogin: this.needsLogin(account),
      ...(this.canUseCachedNickname(account) ? { offlineFallback: true } : {}),
    }))
  }

  select(id: string | null): void {
    if (id !== null) this.find(id)
    if (id !== this.selected) this.commit({ ...this.saved, selected: id })
  }

  async signIn(replace: string | null, beforeSave?: () => void): Promise<void> {
    if (this.login) throw new LauncherError('ACCOUNT_LOGIN_FAILED')
    const previous = replace === null ? undefined : this.find(replace)
    if (previous && !this.needsLogin(previous)) throw new LauncherError('INVALID_INPUT')
    const attempt = new AbortController()
    this.login = attempt
    let tokens: AccountTokens | undefined
    try {
      await this.store.checkAvailable()
      // Signing in again to an account that had wardrobe access asks for it again, so the wardrobe does not need a second consent.
      const wantsWardrobe = previous?.wardrobe === true
      tokens = await this.api.authorize(attempt.signal, wantsWardrobe ? WARDROBE_SCOPES : undefined)
      const wardrobe = wantsWardrobe && this.grantsWardrobe(tokens)
      const refreshExpiresAt = this.now() + REFRESH_LIFETIME_MS
      attempt.signal.throwIfAborted()
      const profile = await this.api.me(tokens.access_token)
      const accountKey = this.api.accountKey(tokens.refresh_token)
      const encryptedRefreshToken = await this.store.encrypt(tokens.refresh_token)
      const matches = (account: StoredAccount) =>
        account.id === previous?.id || (accountKey !== null && account.accountKey === accountKey)
      await Promise.all(this.saved.accounts.filter(matches).map(({ id }) =>
        this.refreshing.get(id)?.catch(() => undefined)))
      attempt.signal.throwIfAborted()
      if (previous) this.find(previous.id)
      const replaced = this.saved.accounts.filter(matches).map(({ id }) => this.find(id))
      const anchor = replaced[0]
      // Use a new local ID to fence off requests still using a superseded grant.
      const id = randomUUID()
      const record: StoredAccount = { id, profile, encryptedRefreshToken, refreshExpiresAt, refreshUncertain: false }
      if (accountKey !== null) record.accountKey = accountKey
      if (wardrobe) record.wardrobe = true
      beforeSave?.()
      this.commit({
        selected: id,
        accounts: anchor
          ? this.saved.accounts.flatMap((account) => account.id === anchor.id ? [record] : matches(account) ? [] : [account])
          : [...this.saved.accounts, record],
      })
      this.cacheAccess(id, tokens)
      tokens = undefined
      for (const existing of replaced) {
        this.access.delete(existing.id)
        if (this.playerPoll?.id === existing.id) this.playerPoll = undefined
        if (existing.encryptedRefreshToken) {
          void this.store.decrypt(existing).then((token) => this.api.revoke(token)).catch(() => undefined)
        }
      }
    } finally {
      if (tokens) void this.api.revoke(tokens.refresh_token).catch(() => undefined)
      this.login = undefined
    }
  }

  cancelSignIn(): void { this.login?.abort(new LauncherError('CANCELLED')) }

  /**
   * Ask the site for wardrobe access for a saved account: a new PKCE authorization with its own consent page. The old grant
   * stays until the new one is confirmed to belong to the same account (`/me` with the new token, then the account key or the
   * nickname). Denial, cancellation, another account or any failure keep the old sign-in and revoke the new grant.
   */
  async grantWardrobe(id: string): Promise<void> {
    if (this.login) throw new LauncherError('ACCOUNT_LOGIN_FAILED')
    this.find(id)
    const attempt = new AbortController()
    this.login = attempt
    let tokens: AccountTokens | undefined
    try {
      await this.store.checkAvailable()
      tokens = await this.api.authorize(attempt.signal, WARDROBE_SCOPES)
      attempt.signal.throwIfAborted()
      if (!this.grantsWardrobe(tokens)) {
        throw new LauncherError('WARDROBE_CONSENT_REQUIRED', { details: 'the site granted no wardrobe scope' })
      }
      const profile = await this.api.me(tokens.access_token)
      const accountKey = this.api.accountKey(tokens.refresh_token)
      attempt.signal.throwIfAborted()
      if (!this.sameAccount(this.find(id), accountKey, profile)) throw new LauncherError('WARDROBE_ACCOUNT_MISMATCH')
      const encryptedRefreshToken = await this.store.encrypt(tokens.refresh_token)
      // A rotation of the old grant writes its token when it ends; let it finish so it cannot overwrite the new pair.
      for (let pending = this.refreshing.get(id); pending; pending = this.refreshing.get(id)) await pending.catch(() => undefined)
      attempt.signal.throwIfAborted()
      const latest = this.find(id)
      if (!this.sameAccount(latest, accountKey, profile)) throw new LauncherError('WARDROBE_ACCOUNT_MISMATCH')
      const record: StoredAccount = { ...latest, profile, encryptedRefreshToken, refreshExpiresAt: this.now() + REFRESH_LIFETIME_MS, refreshUncertain: false, wardrobe: true }
      if (accountKey !== null) record.accountKey = accountKey
      this.replace(record)
      this.cacheAccess(id, tokens)
      tokens = undefined
      if (this.playerPoll?.id === id) this.playerPoll = undefined
      if (latest.encryptedRefreshToken) {
        void this.store.decrypt(latest).then((token) => this.api.revoke(token)).catch(() => undefined)
      }
    } finally {
      if (tokens) void this.api.revoke(tokens.refresh_token).catch(() => undefined)
      this.login = undefined
    }
  }

  /**
   * Run a request for the selected account with its access token. Rejects with CANCELLED when that account is no longer the
   * selected one before the request starts or by the time it answers, so a late reply never reaches another account.
   */
  async forSelected<T>(id: string, run: (token: string) => Promise<T>): Promise<T> {
    if (id !== this.selected) throw new LauncherError('CANCELLED')
    const result = await this.authorized(id, (token) => {
      if (id !== this.selected) throw new LauncherError('CANCELLED')
      return run(token)
    }).catch((e: unknown) => {
      // The site no longer gives this grant the wardrobe; the next sign-in asks for the profile only.
      if (isLauncherError(e) && e.code === 'WARDROBE_CONSENT_REQUIRED') {
        const latest = this.saved.accounts.find((account) => account.id === id)
        if (latest?.wardrobe) this.replace({ ...latest, wardrobe: false }, false)
      }
      throw e
    })
    if (id !== this.selected || this.closing.has(id)) throw new LauncherError('CANCELLED')
    return result
  }

  /** A reply without `scope` is taken as the requested scope, as in RFC 6749 §5.1. */
  private grantsWardrobe(tokens: AccountTokens): boolean {
    return tokens.scope === undefined || tokens.scope.split(' ').includes(WARDROBE_SCOPE)
  }

  private sameAccount(account: StoredAccount, accountKey: string | null, profile: AccountProfile): boolean {
    if (account.accountKey !== undefined && accountKey !== null) return account.accountKey === accountKey
    // Without a stable key (an older or non-Google grant), require the same site nickname.
    return account.accountKey === undefined && profile.nickname !== null && profile.nickname === account.profile.nickname
  }

  openProfile(): Promise<void> { return this.api.openProfile() }

  async recheck(id: string, useCache = false): Promise<StoredAccount> {
    const initial = this.find(id)
    if (useCache && this.canUseCachedNickname(initial)) return initial
    try {
      const profile = await this.authorized(id, (token) => this.api.me(token))
      const latest = this.find(id)
      if (latest.encryptedRefreshToken === null) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
      const updated = { ...latest, profile }
      if (JSON.stringify(latest.profile) !== JSON.stringify(profile)) this.replace(updated)
      return updated
    } catch (e) {
      if (useCache && isLauncherError(e) && e.code === 'ACCOUNT_UNAVAILABLE') {
        const latest = this.find(id)
        if (!this.needsLogin(latest) || this.canUseCachedNickname(latest)) return latest
      }
      throw e
    }
  }

  async players(id: string, serverIds: readonly string[]): Promise<PlayerNames> {
    if (id !== this.selected || serverIds.length === 0) return {}
    const account = this.find(id)
    if (this.expireIfNeeded(account) || this.needsLogin(account)) return {}
    if (!this.playerPollPending && this.now() >= this.playerPollAfter) {
      this.playerPollPending = true
      this.playerPoll = { id, names: this.readPlayers(id, serverIds).finally(() => {
        this.playerPollPending = false
        this.playerPollAfter = Math.max(this.playerPollAfter, this.now() + SERVER_STATUS_INTERVAL_MS)
      }) }
    }
    const poll = this.playerPoll
    if (poll?.id !== id) return {}
    const names = await poll.names
    return id === this.selected && poll === this.playerPoll && !this.needsLogin(this.find(id)) ? names : {}
  }

  private async readPlayers(id: string, serverIds: readonly string[]): Promise<PlayerNames> {
    const result = await Promise.all(serverIds.map(async (serverId) => {
      try {
        const reply = await this.authorized(id, (token) => {
          if (id !== this.selected) throw new LauncherError('CANCELLED')
          return this.api.players(token, serverId)
        })
        if ('retryAfterMs' in reply) {
          this.playerPollAfter = Math.max(this.playerPollAfter, this.now() + reply.retryAfterMs)
          return []
        }
        return [[serverId, reply.players] as const]
      } catch {
        return []
      }
    }))
    return Object.fromEntries(result.flat())
  }

  async signOut(id: string): Promise<void> {
    this.find(id)
    this.closing.add(id)
    try {
      // Wait for a rotation already in progress, then revoke the latest persisted token.
      await this.refreshing.get(id)?.catch(() => undefined)
      const account = this.saved.accounts.find((item) => item.id === id)
      this.commit({
        selected: this.selected === id ? null : this.selected,
        accounts: this.saved.accounts.filter((item) => item.id !== id),
      })
      this.access.delete(id)
      if (this.playerPoll?.id === id) this.playerPoll = undefined
      if (account?.encryptedRefreshToken) {
        try {
          await this.api.revoke(await this.store.decrypt(account))
        } catch {
          throw new LauncherError('ACCOUNT_LOGOUT_FAILED')
        }
      }
    } finally {
      this.closing.delete(id)
    }
  }

  private async authorized<T>(id: string, run: (token: string) => Promise<T>): Promise<T> {
    const first = await this.accessFor(id)
    try {
      return await run(first.token)
    } catch (e) {
      if (!isLauncherError(e) || e.code !== 'ACCOUNT_REAUTH_REQUIRED') throw e
      // Several requests may see the same rejected access token. Rotate it only once.
      if (this.access.get(id) === first) this.access.delete(id)
      const next = await this.accessFor(id)
      try {
        return await run(next.token)
      } catch (retryError) {
        if (isLauncherError(retryError) && retryError.code === 'ACCOUNT_REAUTH_REQUIRED' && this.access.get(id) === next) {
          this.requireLogin(id)
        }
        throw retryError
      }
    }
  }

  private accessFor(id: string): Promise<Access> {
    const account = this.find(id)
    const pending = this.refreshing.get(id)
    if (pending) return pending
    if (this.expireIfNeeded(account) || this.needsLogin(account)) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
    const cached = this.access.get(id)
    if (cached && cached.expiresAt > this.now() + 10_000) return Promise.resolve(cached)
    const request = this.rotate(account).finally(() => {
      this.refreshing.delete(id)
      if (this.saved.accounts.some((entry) => entry.id === id && entry.refreshUncertain)) this.changed()
    })
    this.refreshing.set(id, request)
    return request
  }

  private async rotate(account: StoredAccount): Promise<Access> {
    let refreshToken: string
    try {
      refreshToken = await this.store.decrypt(account)
    } catch {
      this.requireLogin(account.id)
      throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
    }

    // Reserve the one-time token on disk before sending it. A crash or uncertain reply
    // leaves this mark in place, so even a new process will never send that token again.
    const current = this.find(account.id)
    if (this.expireIfNeeded(current)) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
    this.replace({ ...current, refreshUncertain: true }, false)
    try {
      const tokens = await this.api.refresh(refreshToken)
      if (tokens.refresh_token === refreshToken) throw new LauncherError('ACCOUNT_UNAVAILABLE')
      const encryptedRefreshToken = await this.store.encrypt(tokens.refresh_token)
      const latest = this.saved.accounts.find(({ id }) => id === account.id)
      if (!latest) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
      this.replace({ ...latest, encryptedRefreshToken, refreshUncertain: false }, false)
      return this.cacheAccess(account.id, tokens)
    } catch (e) {
      if (isLauncherError(e) && e.code === 'ACCOUNT_REAUTH_REQUIRED') this.requireLogin(account.id)
      // The site never saw this token (offline, DNS, refused connection), so it stays usable: release the reservation
      // instead of leaving the account on its cached nickname until the next sign-in.
      if (isLauncherError(e) && e.code === 'ACCOUNT_UNAVAILABLE' && e.details === REQUEST_NOT_SENT) {
        const latest = this.saved.accounts.find(({ id }) => id === account.id)
        if (latest?.refreshUncertain && latest.encryptedRefreshToken === current.encryptedRefreshToken) {
          this.replace({ ...latest, refreshUncertain: false }, false)
        }
      }
      throw e
    }
  }

  private requireLogin(id: string): void {
    this.access.delete(id)
    const latest = this.saved.accounts.find((account) => account.id === id)
    if (latest?.encryptedRefreshToken) this.replace({ ...latest, encryptedRefreshToken: null, refreshUncertain: false })
  }

  private needsLogin(account: StoredAccount): boolean {
    return account.encryptedRefreshToken === null || account.refreshExpiresAt <= this.now() ||
      this.canUseCachedNickname(account)
  }

  private expireIfNeeded(account: StoredAccount): boolean {
    if (account.refreshExpiresAt > this.now()) return false
    // Let an in-flight rotation finish, so the expiry cannot race the durable token write.
    if (!this.refreshing.has(account.id)) this.requireLogin(account.id)
    return true
  }

  private canUseCachedNickname(account: StoredAccount): boolean {
    return account.encryptedRefreshToken !== null && account.refreshUncertain &&
      account.refreshExpiresAt > this.now() && !this.refreshing.has(account.id)
  }

  private cacheAccess(id: string, tokens: AccountTokens): Access {
    const access = { token: tokens.access_token, expiresAt: this.now() + tokens.expires_in * 1000 }
    this.access.set(id, access)
    return access
  }

  private find(id: string): StoredAccount {
    const account = this.saved.accounts.find((item) => item.id === id)
    if (this.closing.has(id) || !account) throw new LauncherError('INVALID_INPUT')
    return account
  }

  private replace(record: StoredAccount, notify = true): void {
    this.commit({ ...this.saved, accounts: this.saved.accounts.map((item) => item.id === record.id ? record : item) }, notify)
  }

  private commit(state: SavedAccounts, notify = true): void {
    try {
      this.store.save(state)
    } catch {
      throw new LauncherError('ACCOUNT_STORAGE_FAILED')
    }
    this.saved = state
    if (notify) this.changed()
  }
}
