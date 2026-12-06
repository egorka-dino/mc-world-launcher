import { z } from 'zod'

/**
 * MC World wardrobe (ARCHITECTURE §17). The site keeps each player's skins and capes; the launcher lists them, previews them
 * and selects the active ones through `/api/launcher/wardrobe/{skins|capes}` with the account's bearer token. Every request
 * runs in main; the renderer only sees the parsed metadata and PNG data URLs of the selected account.
 */
export const WARDROBE_KINDS = ['skins', 'capes'] as const
export type WardrobeKind = (typeof WARDROBE_KINDS)[number]
export const wardrobeKindSchema = z.enum(WARDROBE_KINDS)

/** Page size the launcher asks for (the site accepts 1–50). */
export const WARDROBE_PAGE_SIZE = 20
/** A wardrobe PNG is a few kilobytes; anything larger is not a texture the launcher should hold in memory. */
export const WARDROBE_TEXTURE_MAX_BYTES = 512 * 1024
/** Largest texture side the preview accepts (HD skins are multiples of 64). */
export const WARDROBE_TEXTURE_MAX_SIDE = 1024

const id = z.uuid()
const timestamp = z.string().min(1).max(64)
const name = z.string().max(200).transform((value) => value.replace(/\p{Cc}/gu, '').slice(0, 64))
const side = z.int().min(1).max(WARDROBE_TEXTURE_MAX_SIDE)

export const skinItemSchema = z.object({
  id,
  name,
  width: side,
  height: side,
  revision: z.int().nonnegative(),
  createdAt: timestamp,
  updatedAt: timestamp,
  model: z.enum(['classic', 'slim']),
})
export type WardrobeSkin = z.infer<typeof skinItemSchema>

export const capeItemSchema = z.object({
  id,
  name,
  width: z.literal(64),
  height: z.literal(32),
  revision: z.int().nonnegative(),
  createdAt: timestamp,
  updatedAt: timestamp,
  elytra: z.boolean(),
})
export type WardrobeCape = z.infer<typeof capeItemSchema>
export type WardrobeItem = WardrobeSkin | WardrobeCape

const cursor = z.string().min(1).max(512)

/** Raw list reply. Items that fail validation are skipped, not the whole page. */
export const wardrobeListSchema = z.object({
  hasProfile: z.boolean(),
  activeId: id.nullable(),
  items: z.array(z.unknown()).max(50),
  nextCursor: cursor.nullable(),
})

export const wardrobeStateSchema = z.object({ hasProfile: z.boolean(), activeId: id.nullable() })
export type WardrobeState = z.infer<typeof wardrobeStateSchema>

export const wardrobeErrorSchema = z.object({ error: z.string().max(64) })

export interface WardrobePage<K extends WardrobeKind = WardrobeKind> {
  /** Local account the page belongs to; the renderer drops a page for any other account. */
  accountId: string
  kind: K
  hasProfile: boolean
  activeId: string | null
  items: K extends 'skins' ? WardrobeSkin[] : WardrobeCape[]
  nextCursor: string | null
}

/**
 * Outcome of a selection. `applied`: the site now wears `activeId`. `conflict`: the appearance changed elsewhere (another
 * device or the site) since the launcher showed it; `activeId` is the current one. `profileRequired`: the player has no
 * nickname profile on the site yet. `missing`: the item was deleted on the site.
 */
export type WardrobeSelectOutcome = 'applied' | 'conflict' | 'profileRequired' | 'missing'

export interface WardrobeSelection {
  accountId: string
  kind: WardrobeKind
  outcome: WardrobeSelectOutcome
  /** `null` for `missing`: the site did not say. */
  state: WardrobeState | null
}

export interface WardrobeTexture {
  accountId: string
  kind: WardrobeKind
  id: string
  revision: number
  width: number
  height: number
  /** `data:image/png;base64,…`, allowed by the renderer CSP (`img-src data:`). */
  dataUrl: string
}

export const wardrobeListPayloadSchema = z.object({ accountId: z.uuid(), kind: wardrobeKindSchema, cursor: cursor.nullable() }).strict()
export const wardrobeTexturePayloadSchema = z
  .object({ accountId: z.uuid(), kind: wardrobeKindSchema, id, revision: z.int().nonnegative() })
  .strict()
export const wardrobeSelectPayloadSchema = z
  .object({ accountId: z.uuid(), kind: wardrobeKindSchema, id: id.nullable(), previousId: id.nullable() })
  .strict()
export const wardrobeAuthorizePayloadSchema = z.object({ accountId: z.uuid() }).strict()

/** Reads one page of list items for a kind, skipping entries that do not match the contract. */
export function parseWardrobeItems<K extends WardrobeKind>(kind: K, raw: readonly unknown[]): WardrobePage<K>['items'] {
  const schema: z.ZodType<WardrobeItem> = kind === 'skins' ? skinItemSchema : capeItemSchema
  const seen = new Set<string>()
  const items: WardrobeItem[] = []
  for (const entry of raw) {
    const parsed = schema.safeParse(entry)
    if (!parsed.success || seen.has(parsed.data.id)) continue
    seen.add(parsed.data.id)
    items.push(parsed.data)
  }
  return items as WardrobePage<K>['items']
}

/** Skins the preview can draw: 64 × 64 (current) or 64 × 32 (legacy), and their HD multiples. */
export function skinLayout(width: number, height: number): 'modern' | 'legacy' | null {
  if (width < 64 || width % 64 !== 0) return null
  if (height === width) return 'modern'
  if (height * 2 === width) return 'legacy'
  return null
}

/** Width and height from a PNG's IHDR chunk, or null when the bytes are not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length < 24 || signature.some((value, index) => bytes[index] !== value)) return null
  // IHDR must be the first chunk: length 13 at byte 8, type at 12.
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  return width > 0 && height > 0 ? { width, height } : null
}
