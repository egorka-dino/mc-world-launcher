import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import type { McWorldAccountStore, SavedAccounts, StoredAccount } from '@core/ports'
import { LauncherError } from '@shared/errors'
import { accountProfileSchema } from './mcWorld'

const recordSchema = z.object({
  id: z.uuid(),
  accountKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  profile: accountProfileSchema,
  encryptedRefreshToken: z.base64().min(1).nullable(),
  refreshExpiresAt: z.int().nonnegative(),
  refreshUncertain: z.boolean(),
  wardrobe: z.boolean().optional(),
})

export interface SecretStorage {
  available(): Promise<boolean>
  encrypt(secret: string): Promise<Buffer>
  decrypt(encoded: Buffer): Promise<string>
}

export class AccountStore implements McWorldAccountStore {
  constructor(private readonly file: string, private readonly secrets: SecretStorage) {}

  read(): SavedAccounts {
    let stored: { selected?: unknown; accounts?: unknown } | undefined
    try {
      stored = JSON.parse(readFileSync(this.file, 'utf8')) as typeof stored
    } catch {
      return { selected: null, accounts: [] }
    }
    const accounts = Array.isArray(stored?.accounts) ? stored.accounts.flatMap((raw: unknown) => {
      const record = recordSchema.safeParse(raw)
      return record.success ? [record.data] : []
    }) : []
    const selected = accounts.find((record) => record.id === stored?.selected)?.id ?? null
    return { selected, accounts }
  }

  save(state: SavedAccounts): void {
    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true })
      // Same-directory rename replaces the full snapshot. If it fails, leave the prior snapshot intact.
      renameSync(temporary, this.file)
    } catch (error) {
      try { rmSync(temporary, { force: true }) } catch { /* The failed snapshot is never read. */ }
      throw error
    }
  }

  async checkAvailable(): Promise<void> {
    if (!(await this.secrets.available().catch(() => false))) throw new LauncherError('ACCOUNT_STORAGE_FAILED')
  }

  async encrypt(token: string): Promise<string> {
    try {
      return (await this.secrets.encrypt(token)).toString('base64')
    } catch {
      throw new LauncherError('ACCOUNT_STORAGE_FAILED')
    }
  }

  async decrypt(account: StoredAccount): Promise<string> {
    if (account.encryptedRefreshToken === null) throw new LauncherError('ACCOUNT_REAUTH_REQUIRED')
    try {
      return await this.secrets.decrypt(Buffer.from(account.encryptedRefreshToken, 'base64'))
    } catch {
      throw new LauncherError('ACCOUNT_STORAGE_FAILED')
    }
  }
}
