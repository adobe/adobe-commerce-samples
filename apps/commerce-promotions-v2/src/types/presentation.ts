import * as z from 'zod'

const storeViewCode = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
  .refine(value => !['constructor', 'prototype', '__proto__'].includes(value), 'Invalid store-view code.')
const terms = z.string().refine(value => value.trim().length > 0, 'Offer terms must not be blank.')
const text = z.object({
  label: z.string().trim().min(1).max(500).optional(),
  terms: terms.optional()
}).strict()

export const promotionPresentationSchema = z.object({
  promotionId: z.string().min(1).max(100),
  default: text,
  storeViews: z.record(storeViewCode, text),
  canBeDisplayed: z.boolean()
}).strict()

export const presentationSettingsSchema = z.object({
  timeZone: z.string().min(1).refine(value => {
    try { new Intl.DateTimeFormat('en', { timeZone: value }); return true }
    catch { return false }
  }, 'Provide a supported time-zone identifier.'),
  storeViews: z.record(storeViewCode, z.object({ fallbackTerms: terms.optional() }).strict())
}).strict()

const presentations = z.array(promotionPresentationSchema).max(20000).refine(
  values => new Set(values.map(value => value.promotionId)).size === values.length,
  'Each promotion may have only one presentation.'
)
export const presentationStateSchema = z.object({
  schemaVersion: z.literal(1),
  storeId: z.number().int().positive(),
  version: z.number().int().nonnegative(),
  revision: z.string().uuid().nullable(),
  updatedAt: z.iso.datetime({ offset: true }).nullable(),
  settings: presentationSettingsSchema.nullable(),
  promotions: presentations
}).strict().superRefine((value, ctx) => {
  const initialized = value.revision !== null && value.updatedAt !== null && value.settings !== null
  const empty = value.revision === null && value.updatedAt === null && value.settings === null && !value.promotions.length
  if (value.version > 0 ? !initialized : !empty) {
    ctx.addIssue({ code: 'custom', message: 'Presentation state has an inconsistent revision.' })
  }
})

export const presentationRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('promotionPresentation'), revision: z.string().uuid().optional() }).strict(),
  z.object({
    operation: z.literal('savePromotionPresentation'),
    version: z.number().int().nonnegative(),
    settings: presentationSettingsSchema,
    promotions: presentations
  }).strict()
])

export type PromotionPresentation = z.infer<typeof promotionPresentationSchema>
export type PresentationSettings = z.infer<typeof presentationSettingsSchema>
export type PresentationState = z.infer<typeof presentationStateSchema>
export type PresentationRequest = z.infer<typeof presentationRequestSchema>

export function emptyPresentation(storeId: number): PresentationState {
  return presentationStateSchema.parse({
    schemaVersion: 1, storeId, version: 0, revision: null, updatedAt: null, settings: null, promotions: []
  })
}
