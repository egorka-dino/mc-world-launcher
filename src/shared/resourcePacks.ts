import { z } from 'zod'

export const WORKSHOP_PACK_NAME = 'Пак Мастерской'

const resourcePackSetIdSchema = z.templateLiteral(['set:', z.string()]).refine((id) => id.length > 'set:'.length)

export const resourcePackIdSchema = z.union([
  z.literal('workshop'),
  resourcePackSetIdSchema,
])

export const resourcePackSelectionSchema = z.union([z.literal('none'), resourcePackIdSchema])

export type ResourcePackSelection = z.infer<typeof resourcePackSelectionSchema>
export type ResourcePackSetId = z.infer<typeof resourcePackSetIdSchema>
export interface ResourcePackChoice {
  id: z.infer<typeof resourcePackIdSchema>
  name: string
}
