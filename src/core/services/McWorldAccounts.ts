import { randomUUID } from 'node:crypto'
import type { AccountStore, SavedAccounts, StoredAccount } from '@adapters/accounts/accountStore'
import type { AccountTokens, McWorldApi } from '@adapters/accounts/mcWorld'
import { isLauncherError, LauncherError } from '@shared/errors'
import type { WorldAccount } from '@shared/session'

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

  constructor(
    private readonly store: AccountStore,
    private readonly api: McWorldApi,
    private readonly changed: () => void,
    private readonly now = Date.now,
  ) {
    this.saved = store.read()
  }

  get selected(): string | null { return this.saved.selected }

  summaries(): WorldAccount[] {
    return this.saved.accounts.map(({ id, profile, encryptedRefreshToken }) => ({
      id, nickname: profile.nickname, displayName: profile.displayName,
      avatarUrl: profile.avatarUrl, needsLogin: encryptedRefreshToken === null,
    }))
  }

  select(id: string | null): void {
    if (id !== null) this.find(id)
    if (id !== this.selected) this.commit({ ...this.saved, selected: id })
  }

  async signIn(replace: string | null, beforeSave?: () => void): Promise<void> {
    if (this.login) throw new LauncherError('ACCOUNT_LOGIN_FAILED')
    const previous = replace === null ? undefined : this.find(replace)
    if (previous?.encryptedRefreshToken) throw new LauncherError('INVALID_INPUT')
    const attempt = new AbortController()
    this.login = attempt
    let tokens: AccountTokens | undefined
    try {
      await this.store.checkAvailable()
      tokens = await this.api.authorize(attempt.signal)
      attempt.signal.throwIfAborted()
      const profile = await this.api.me(tokens.access_token)
      const encryptedRefreshToken = await this.store.encrypt(tokens.refresh_token)
      if (attempt.signal.aborted) throw new LauncherError('CANCELLED')
      if (previous?.profile.id && previous.profile.id !== profile.id) throw new LauncherError('ACCOUNT_WRONG_USER')
      if (previous) this.find(previous.id)
      let existing = previous ?? this.saved.accounts.find((account) => profile.id && account.profile.id === profile.id)
      if (existing) {
        await this.refreshing.get(existing.id)?.catch(() => undefined)
        existing = this.find(existing.id)
        if (attempt.signal.aborted) throw new LauncherError('CANCELLED')
      }
      const id = existing?.id ?? randomUUID()
      const record = { id, profile, encryptedRefreshToken }
      beforeSave?.()
      this.commit({
        selected: id,
        accounts: existing ? this.saved.accounts.map((account) => account.id === id ? record : account) : [...this.saved.accounts, record],
      })
      this.cacheAccess(id, tokens)
      tokens = undefined
      if (existing?.encryptedRefreshToken) {
        void this.store.decrypt(existing).then((token) => this.api.revoke(token)).catch(() => undefined)
      }
    } finally {
      if (tokens) void this.api.revoke(tokens.refresh_token).catch(() => undefined)
      this.login = undefined
    }
  }

  cancelSignIn(): void { this.login?.abort(new LauncherError('CANCELLED')) }

  openProfile(): Promise<void> { return this.api.openProfile() }

  async recheck(id: string, useCache = false): Promise<StoredAccount> {
    const initial = this.find(id)
    try {
      const profile = await this.authorized(id, (token) => this.api.me(token))
      const latest = this.find(id)
      if (latest.encryptedRefreshToken === null) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
      if (latest.profile.id && latest.profile.id !== profile.id) throw new LauncherError('ACCOUNT_UNAVAILABLE')
      const updated = { ...latest, profile }
      if (JSON.stringify(latest.profile) !== JSON.stringify(profile)) this.replace(updated)
      return updated
    } catch (e) {
      if (useCache && isLauncherError(e) && e.code === 'ACCOUNT_UNAVAILABLE' && initial.encryptedRefreshToken !== null) {
        const latest = this.find(id)
        if (latest.encryptedRefreshToken !== null) return latest
      }
      throw e
    }
  }

  async players(id: string, serverIds: readonly string[]): Promise<Record<string, string[]>> {
    if (id !== this.selected) return {}
    const result = await Promise.all(serverIds.map(async (serverId) => {
      try {
        const names = await this.authorized(id, (token) => this.api.players(token, serverId))
        return [[serverId, names] as const]
      } catch {
        return []
      }
    }))
    return id === this.selected && this.saved.accounts.some((account) => account.id === id && account.encryptedRefreshToken !== null)
      ? Object.fromEntries(result.flat())
      : {}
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
    const cached = this.access.get(id)
    if (cached && cached.expiresAt > this.now() + 10_000) return Promise.resolve(cached)
    const pending = this.refreshing.get(id)
    if (pending) return pending
    const request = this.rotate(account).finally(() => this.refreshing.delete(id))
    this.refreshing.set(id, request)
    return request
  }

  private async rotate(account: StoredAccount): Promise<Access> {
    try {
      const tokens = await this.api.refresh(await this.store.decrypt(account))
      const encryptedRefreshToken = await this.store.encrypt(tokens.refresh_token)
      const latest = this.saved.accounts.find(({ id }) => id === account.id)
      if (!latest) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
      this.replace({ ...latest, encryptedRefreshToken }, false)
      return this.cacheAccess(account.id, tokens)
    } catch (e) {
      // A revoked/expired grant or unavailable key needs a new login. A site or connection outage preserves offline play.
      if (isLauncherError(e) && e.code === 'ACCOUNT_UNAVAILABLE') throw e
      this.requireLogin(account.id)
      throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
    }
  }

  private requireLogin(id: string): void {
    this.access.delete(id)
    const latest = this.saved.accounts.find((account) => account.id === id)
    if (latest?.encryptedRefreshToken) this.replace({ ...latest, encryptedRefreshToken: null })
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
