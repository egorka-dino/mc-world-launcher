import { z } from 'zod'
import type { KeyValueStore } from '@core/ports'
import { LauncherError } from '@shared/errors'
import { accountProfileSchema } from './mcWorld'

const recordSchema = z.object({
  id: z.uuid(),
  profile: accountProfileSchema,
  encryptedRefreshToken: z.base64().min(1).nullable(),
})
const storeKey = 'mcWorldAccounts'
export type StoredAccount = z.infer<typeof recordSchema>
export interface SavedAccounts {
  selected: string | null
  accounts: StoredAccount[]
}

export interface SecretStorage {
  available(): Promise<boolean>
  encrypt(secret: string): Promise<Buffer>
  decrypt(encoded: Buffer): Promise<string>
}

export class AccountStore {
  constructor(private readonly store: KeyValueStore, private readonly secrets: SecretStorage) {}

  read(): SavedAccounts {
    const stored = this.store.get<{ selected?: unknown; accounts?: unknown }>(storeKey)
    const accounts = Array.isArray(stored?.accounts) ? stored.accounts.flatMap((raw: unknown) => {
      const record = recordSchema.safeParse(raw)
      return record.success ? [record.data] : []
    }) : []
    const selected = accounts.find((record) => record.id === stored?.selected)?.id ?? null
    return { selected, accounts }
  }

  save(state: SavedAccounts): void {
    this.store.set(storeKey, state)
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
