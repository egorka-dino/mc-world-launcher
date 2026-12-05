import { LauncherError } from '@shared/errors'
import type { WardrobeKind, WardrobePage, WardrobeSelection, WardrobeTexture } from '@shared/wardrobe'
import { WARDROBE_TEXTURE_MAX_SIDE } from '@shared/wardrobe'
import type { McWorldWardrobeApi } from '../ports'

/** What the wardrobe needs from the account layer (McWorldAccounts). */
export interface WardrobeAccounts {
  readonly selected: string | null
  forSelected<T>(id: string, run: (token: string) => Promise<T>): Promise<T>
  grantWardrobe(id: string): Promise<void>
}

/** Textures kept in main for the selected account: enough for a few pages of thumbnails and previews. */
const CACHE_LIMIT = 120

/**
 * The selected account's MC World wardrobe (ARCHITECTURE §17). Requests run only for the selected account; private textures
 * live in memory, belong to one account and are dropped as soon as another account (or none) is selected.
 */
export class WardrobeService {
  private readonly textures = new Map<string, WardrobeTexture>()
  private owner: string | null = null

  constructor(private readonly accounts: WardrobeAccounts, private readonly api: McWorldWardrobeApi) {}

  /** Call on every session change: switching or signing out drops the previous account's textures. */
  syncAccount(): void {
    if (this.owner !== this.accounts.selected) this.clear()
  }

  clear(): void {
    this.textures.clear()
    this.owner = this.accounts.selected
  }

  async list<K extends WardrobeKind>(accountId: string, kind: K, cursor: string | null): Promise<WardrobePage<K>> {
    this.syncAccount()
    const page = await this.accounts.forSelected(accountId, (token) => this.api.wardrobeList(token, kind, cursor))
    return { ...page, accountId }
  }

  async texture(accountId: string, kind: WardrobeKind, id: string, revision: number): Promise<WardrobeTexture> {
    this.syncAccount()
    const key = `${kind}:${id}:${revision}`
    const cached = this.textures.get(key)
    if (cached && this.owner === accountId) {
      this.textures.delete(key)
      this.textures.set(key, cached)
      return cached
    }
    const { png, width, height } = await this.accounts.forSelected(accountId, (token) => this.api.wardrobeTexture(token, kind, id))
    if (width > WARDROBE_TEXTURE_MAX_SIDE || height > WARDROBE_TEXTURE_MAX_SIDE) {
      throw new LauncherError('ACCOUNT_UNAVAILABLE', { details: 'wardrobe texture is too large' })
    }
    const texture: WardrobeTexture = {
      accountId, kind, id, revision, width, height,
      dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
    }
    this.syncAccount()
    if (this.owner === accountId) {
      this.textures.set(key, texture)
      while (this.textures.size > CACHE_LIMIT) this.textures.delete(this.textures.keys().next().value!)
    }
    return texture
  }

  async select(accountId: string, kind: WardrobeKind, id: string | null, previousId: string | null): Promise<WardrobeSelection> {
    this.syncAccount()
    const result = await this.accounts.forSelected(accountId, (token) => this.api.wardrobeSelect(token, kind, id, previousId))
    return { ...result, accountId }
  }

  /** Browser consent for the wardrobe scope; the account keeps its old sign-in when this fails. */
  authorize(accountId: string): Promise<void> {
    return this.accounts.grantWardrobe(accountId)
  }
}
