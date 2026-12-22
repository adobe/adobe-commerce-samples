import { storeMapSchema } from './scope'
import * as z from 'zod'

const id = z.number().int().positive()
const flag = z.union([z.literal(0), z.literal(1)])
const actions = z.enum(['by_percent', 'by_fixed', 'to_percent', 'to_fixed'])
export const nativeDate = z.string().max(19).refine(value => {
  if (!value) return true
  if (!/^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?$/.test(value)) return false
  const iso = `${value.replace(' ', 'T')}${value.length === 10 ? 'T00:00:00' : ''}Z`
  const timestamp = Date.parse(iso)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 19) === iso.slice(0, 19)
},
'Use YYYY-MM-DD or YYYY-MM-DD HH:MM:SS (UTC).')

export interface CatalogCondition {
  aggregator?: 'all' | 'any'
  match?: boolean
  conditions?: CatalogCondition[]
  attribute_code?: string
  operator?: string
  value?: string
}
export const catalogConditionSchema: z.ZodType<CatalogCondition> = z.lazy(() => z.union([
  z.object({
    aggregator: z.enum(['all', 'any']), match: z.boolean(),
    conditions: z.array(catalogConditionSchema).max(100)
  }).strict(),
  z.object({ attribute_code: z.string().min(1).max(100), operator: z.string().min(1).max(20), value: z.string().min(1).max(4000) }).strict()
]))
const rootCondition = z.object({
  aggregator: z.enum(['all', 'any']), match: z.boolean(), conditions: z.array(catalogConditionSchema).max(100)
}).strict()
export const nativeCatalogDraftSchema = z.object({
  name: z.string().trim().min(1).max(255), description: z.string().max(10000),
  simple_action: actions, discount_amount: z.number().finite().min(0).max(1_000_000_000),
  customer_group_ids: z.array(z.number().int().nonnegative()).min(1).max(1000),
  sort_order: z.number().int().min(0).max(2147483647), stop_rules_processing: flag,
  from_date: nativeDate, to_date: nativeDate, condition: rootCondition,
  /** Websites the rule applies on; the app's own website when absent. */
  website_ids: z.array(z.number().int().positive()).min(1).max(1000).optional()
}).strict().superRefine((rule, ctx) => {
  if (rule.simple_action.endsWith('percent') && rule.discount_amount > 100) {
    ctx.addIssue({ code: 'custom', path: ['discount_amount'], message: 'Percentage cannot exceed 100.' })
  }
  if (rule.from_date && rule.to_date && `${rule.from_date}${rule.from_date.length === 10 ? ' 00:00:00' : ''}` >
    `${rule.to_date}${rule.to_date.length === 10 ? ' 23:59:59' : ''}`) {
    ctx.addIssue({ code: 'custom', path: ['to_date'], message: 'End must not precede start.' })
  }
})
export type NativeCatalogDraft = z.infer<typeof nativeCatalogDraftSchema>
export const nativeCatalogRuleSchema = nativeCatalogDraftSchema.safeExtend({
  rule_id: id, website_ids: z.array(id).min(1), is_active: flag
})
export type NativeCatalogRule = z.infer<typeof nativeCatalogRuleSchema>
export const nativeCatalogMetadataSchema = z.object({
  simple_actions: z.array(z.string().min(1)).min(1),
  condition_attributes: z.array(z.object({
    attribute_code: z.string().min(1), label: z.string(), input_type: z.string(),
    operators: z.array(z.string().min(1)).min(1), value_source: z.string().nullable().optional()
  }))
})
export const nativeCatalogStateSchema = z.object({
  websiteId: id, storeCode: z.string(), currency: z.string(),
  /** Every store view of the instance, and the websites rules may target (those in the store's currency). */
  stores: storeMapSchema.default([]), allowedWebsiteIds: z.array(id).default([]),
  metadata: nativeCatalogMetadataSchema,
  rules: z.array(nativeCatalogRuleSchema),
  fingerprints: z.record(z.string(), z.string()),
  page: id, pageSize: id, total: z.number().int().nonnegative(),
  activationReady: z.boolean(), activationMessage: z.string()
})
export type NativeCatalogState = z.infer<typeof nativeCatalogStateSchema>
export const nativeCatalogRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('nativeCatalogList'), page: id.max(10000).default(1) }).strict(),
  z.object({
    operation: z.literal('nativeCatalogSave'), rule: nativeCatalogDraftSchema, enabled: z.boolean().default(false),
    ruleId: id.optional(), expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional()
  }).strict().refine(value => (value.ruleId === undefined) === (value.expectedFingerprint === undefined),
    'Editing requires both a rule ID and the fingerprint from the latest read.'),
  z.object({
    operation: z.literal('nativeCatalogStatus'), ruleId: id,
    expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/), enabled: z.boolean(), confirmed: z.literal(true)
  }).strict()
])
export const nativeCatalogSavedSchema = z.object({ rule: nativeCatalogRuleSchema, fingerprint: z.string() })
