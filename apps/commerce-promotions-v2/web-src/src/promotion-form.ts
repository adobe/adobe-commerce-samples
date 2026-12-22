import { ruleSchema, type Rule } from '../../src/types/rules'
import { managedRulesSchema } from '../../src/types/management'
import { pricingOfferSchema, type PricingOffer } from '../../src/types/offers'
import { localDateTime } from './management'
import type { Scoped } from '../../src/types/scope'
import { approverEmailsSchema } from '../../src/types/approvals'

export interface ApprovalDraft { required: boolean; emails: string[] }

/** Adds a typed address to the selected approvers; throws unless it is exactly one valid email. */
export function addApproverEmail(emails: readonly string[], input: string): string[] {
  const result = approverEmailsSchema.safeParse([...emails, input.trim()])
  if (!result.success) throw new Error('Enter between 1 and 100 valid approver email addresses. Add one address at a time.')
  return result.data
}

/** The approvers to request on save, or undefined when approval is not required. */
export function approvalRequestFromDraft(draft: ApprovalDraft): string[] | undefined {
  if (!draft.required) return undefined
  const result = approverEmailsSchema.safeParse(draft.emails)
  if (!result.success) throw new Error('Add at least one approver email address.')
  return result.data
}

export type ProductMode = 'all' | 'products' | 'categories' | 'combined'
export type AudienceMode = 'all' | 'groups' | 'customers' | 'combined'
export interface PromotionDraft {
  name: string; kind: Rule['kind']; value: string; status: Rule['status']
  starts: string; ends: string; minimumEnabled: boolean; minimum: string
  productMode: ProductMode; audienceMode: AudienceMode
  skus: string[]; categories: string[]; groups: string[]; customers: string[]
  tiers: Rule['milestones']
  quantityTiers: NonNullable<Rule['quantity_tiers']>
  tierAggregation: NonNullable<Rule['tier_aggregation']>
  setItems: NonNullable<Rule['set_items']>
  setDiscountType: NonNullable<Rule['set_discount_type']>
  setLimitEnabled: boolean; setLimit: string
  groupSize: string
  groupSelection: NonNullable<Rule['group_selection']>
  groupLimitEnabled: boolean; groupLimit: string
  /** Every-$X promotions: the spend step. */
  step: string
  capEnabled: boolean; cap: string
  requiresRedemption: boolean
}

/** Kinds that take an optional maximum discount per order. */
export const cappedKind = (kind: Rule['kind']) => kind === 'PERCENT' || kind === 'STEP'

export function promotionDateTime(value: string, original?: string): string {
  return original && value === localDateTime(original) ? original : value
}

export function promotionStateChange(status: Rule['status'], starts: string, now = Date.now(), original?: string) {
  const date = new Date(now)
  return {
    status,
    starts: status === 'ACTIVE' && Date.parse(promotionDateTime(starts, original)) > now
      ? `${localDateTime(date.toISOString())}:${String(date.getSeconds()).padStart(2, '0')}.${String(date.getMilliseconds()).padStart(3, '0')}`
      : starts
  }
}

export function promotionDraft(source?: Rule, kind: Rule['kind'] = 'PERCENT', now = Date.now()): PromotionDraft {
  return {
    name: source?.description ?? '', kind: source?.kind ?? kind, value: String(source?.value ?? 10),
    requiresRedemption: source?.requires_redemption ?? false,
    status: source?.status ?? 'DRAFT', starts: localDateTime(source?.valid_from ?? new Date(now).toISOString()),
    ends: localDateTime(source?.valid_to ?? new Date(now + 30 * 86400000).toISOString()),
    minimumEnabled: !!source?.minimum_subtotal, minimum: String(source?.minimum_subtotal ?? 0),
    skus: [...source?.skus ?? []], categories: [...source?.category_ids ?? []],
    groups: [...source?.customer_groups ?? []], customers: [...source?.customer_ids ?? []],
    productMode: source?.skus.length ? source.category_ids.length ? 'combined' : 'products' : source?.category_ids.length ? 'categories' : 'all',
    audienceMode: source?.customer_groups.length ? source.customer_ids.length ? 'combined' : 'groups' : source?.customer_ids.length ? 'customers' : 'all',
    tiers: source?.milestones.length ? source.milestones.map(tier => ({ ...tier })) : [{ threshold: 100, discount: 10 }],
    quantityTiers: source?.quantity_tiers?.length ? source.quantity_tiers.map(tier => ({ ...tier })) : [{ minimum: 2, discount_type: 'PERCENT', value: 10 }],
    tierAggregation: source?.tier_aggregation ?? 'TARGET',
    setItems: source?.set_items?.length ? source.set_items.map(item => ({ ...item })) : [{ sku: '', quantity: 1 }],
    setDiscountType: source?.set_discount_type ?? 'SET_PRICE',
    setLimitEnabled: source?.set_limit !== undefined,
    setLimit: String(source?.set_limit ?? 1),
    groupSize: String(source?.group_size ?? 3),
    groupSelection: source?.group_selection ?? 'MOST_EXPENSIVE',
    groupLimitEnabled: source?.group_limit !== undefined,
    groupLimit: String(source?.group_limit ?? 1),
    step: String(source?.step_amount ?? 100),
    capEnabled: source?.maximum_discount !== undefined, cap: String(source?.maximum_discount ?? 50)
  }
}

export function validatePromotionStep(draft: PromotionDraft, step: number): void {
  if (step === 0) {
    if (!draft.name.trim()) throw new Error('Give your promotion a name.')
    if (draft.kind !== 'MILESTONE' && draft.kind !== 'QUANTITY_TIERS' && (!draft.value.trim() || !Number.isFinite(Number(draft.value)) || Number(draft.value) < 0)) {
      throw new Error('Enter a valid discount amount.')
    }
    if ((draft.kind === 'PERCENT' || (draft.kind === 'PRODUCT_SET' && draft.setDiscountType === 'PERCENT')) && Number(draft.value) > 100) {
      throw new Error('Percentage discounts cannot exceed 100%.')
    }
    if (draft.kind === 'PRODUCT_SET' && draft.setDiscountType === 'PERCENT' && !(Number(draft.value) > 0)) {
      throw new Error('Enter a positive percentage off the set.')
    }
    if (draft.kind === 'STEP' && !(Number(draft.value) > 0)) throw new Error('Enter a discount for each spend step.')
    if (draft.kind === 'STEP' && !(Number(draft.step) > 0)) throw new Error('Enter a positive spend step.')
    if (cappedKind(draft.kind) && draft.capEnabled && !(Number(draft.cap) > 0)) throw new Error('Enter a positive maximum discount.')
    if (draft.kind === 'MILESTONE' && (!draft.tiers.length || draft.tiers.some(tier => !Number.isFinite(tier.threshold) || tier.threshold <= 0 || !Number.isFinite(tier.discount) || tier.discount < 0))) {
      throw new Error('Add a spend tier with a positive threshold and a valid discount.')
    }
    if (draft.kind === 'MILESTONE' && new Set(draft.tiers.map(tier => tier.threshold)).size !== draft.tiers.length) {
      throw new Error('Each spend tier must have a different threshold.')
    }
    if (draft.kind === 'QUANTITY_TIERS') {
      if (!draft.quantityTiers.length || draft.quantityTiers.some(tier =>
        !Number.isInteger(tier.minimum) || tier.minimum <= 0 || !Number.isFinite(tier.value) || tier.value <= 0
        || (tier.discount_type === 'PERCENT' && tier.value > 100))) {
        throw new Error('Add a quantity tier with a positive whole-unit minimum and a valid discount.')
      }
      if (new Set(draft.quantityTiers.map(tier => tier.minimum)).size !== draft.quantityTiers.length) {
        throw new Error('Each quantity tier must have a different unit threshold.')
      }
    }
    if (draft.kind === 'PRODUCT_SET') {
      if (!draft.setItems.length || draft.setItems.some(item => !item.sku.trim() || !Number.isInteger(item.quantity) || item.quantity <= 0)) {
        throw new Error('Add at least one product SKU and a positive whole quantity to the set.')
      }
      if (new Set(draft.setItems.map(item => item.sku.trim())).size !== draft.setItems.length) {
        throw new Error('Each product in a set may appear only once.')
      }
      if (draft.setLimitEnabled && (!Number.isInteger(Number(draft.setLimit)) || Number(draft.setLimit) <= 0)) {
        throw new Error('Enter a positive whole-number limit of sets per order.')
      }
    }
    if (draft.kind === 'GROUP_PRICE') {
      if (!Number.isInteger(Number(draft.groupSize)) || Number(draft.groupSize) < 2) {
        throw new Error('Enter a whole-number group size of at least 2.')
      }
      if (draft.groupLimitEnabled && (!Number.isInteger(Number(draft.groupLimit)) || Number(draft.groupLimit) <= 0)) {
        throw new Error('Enter a positive whole-number limit of groups per order.')
      }
    }
  }
  if (step === 1) {
    if (draft.kind !== 'PRODUCT_SET' && draft.productMode === 'products' && !draft.skus.length) throw new Error('Search for and select at least one product.')
    if (draft.kind !== 'PRODUCT_SET' && draft.productMode === 'categories' && !draft.categories.length) throw new Error('Search for and select at least one category.')
    if (draft.audienceMode === 'groups' && !draft.groups.length) throw new Error('Select at least one customer group.')
    if (draft.audienceMode === 'customers' && !draft.customers.length) throw new Error('Select at least one customer.')
    if (draft.minimumEnabled && (!draft.minimum.trim() || !Number.isFinite(Number(draft.minimum)) || Number(draft.minimum) < 0)) {
      throw new Error('Enter a valid minimum spend.')
    }
  }
  if (step === 2) {
    if (draft.requiresRedemption && !['DRAFT', 'ARCHIVED'].includes(draft.status)) throw new Error('Keep coupon promotions as Draft or Archived; activate their codes in Coupons.')
    if (!Number.isFinite(Date.parse(draft.starts)) || !Number.isFinite(Date.parse(draft.ends))) throw new Error('Choose valid start and end dates.')
    if (Date.parse(draft.ends) <= Date.parse(draft.starts)) throw new Error('The end date must be after the start date.')
  }
}

export function promotionFromDraft(draft: PromotionDraft, id: string, source?: Rule): Rule {
  for (let step = 0; step < 3; step++) validatePromotionStep(draft, step)
  const setItems = draft.kind === 'PRODUCT_SET'
    ? draft.setItems.map(item => ({ sku: item.sku.trim(), quantity: item.quantity }))
    : []
  const result = ruleSchema.parse({
    ...source, id, description: draft.name.trim(), kind: draft.kind,
    value: draft.kind === 'MILESTONE' || draft.kind === 'QUANTITY_TIERS' ? 0 : Number(draft.value), status: draft.status,
    scope: source?.scope ?? 'CART', priority: source?.priority ?? 10,
    valid_from: source && draft.starts === localDateTime(source.valid_from) ? source.valid_from : new Date(draft.starts).toISOString(),
    valid_to: source && draft.ends === localDateTime(source.valid_to) ? source.valid_to : new Date(draft.ends).toISOString(),
    minimum_subtotal: draft.minimumEnabled ? Number(draft.minimum) : 0,
    skus: draft.kind === 'PRODUCT_SET' ? [] : ['products', 'combined'].includes(draft.productMode) ? draft.skus : [],
    category_ids: draft.kind === 'PRODUCT_SET' ? [] : ['categories', 'combined'].includes(draft.productMode) ? draft.categories : [],
    customer_groups: ['groups', 'combined'].includes(draft.audienceMode) ? draft.groups : [],
    customer_ids: ['customers', 'combined'].includes(draft.audienceMode) ? draft.customers : [],
    milestones: draft.kind === 'MILESTONE' ? draft.tiers : [],
    quantity_tiers: draft.kind === 'QUANTITY_TIERS' ? [...draft.quantityTiers].sort((a, b) => a.minimum - b.minimum) : undefined,
    tier_aggregation: draft.kind === 'QUANTITY_TIERS' ? draft.tierAggregation : undefined,
    set_items: draft.kind === 'PRODUCT_SET' ? setItems : undefined,
    set_discount_type: draft.kind === 'PRODUCT_SET' ? draft.setDiscountType : undefined,
    set_limit: draft.kind === 'PRODUCT_SET' && draft.setLimitEnabled ? Number(draft.setLimit) : undefined,
    group_size: draft.kind === 'GROUP_PRICE' ? Number(draft.groupSize) : undefined,
    group_selection: draft.kind === 'GROUP_PRICE' ? draft.groupSelection : undefined,
    group_limit: draft.kind === 'GROUP_PRICE' && draft.groupLimitEnabled ? Number(draft.groupLimit) : undefined,
    requires_redemption: draft.requiresRedemption,
    step_amount: draft.kind === 'STEP' ? Number(draft.step) : undefined,
    maximum_discount: cappedKind(draft.kind) && draft.capEnabled ? Number(draft.cap) : undefined
  })
  managedRulesSchema.parse([result])
  return result
}

export interface CampaignPolicy {
  priority: string; scope: Rule['scope']; stacking: NonNullable<Rule['stacking_mode']> | ''
  exclusiveGroup: string; stopAll: boolean; stopScope: boolean
}
export function campaignPolicy(source: Rule | PricingOffer): CampaignPolicy {
  return {
    priority: String(source.priority), scope: 'kind' in source ? source.scope : 'CART',
    stacking: 'kind' in source ? source.stacking_mode ?? '' : '',
    exclusiveGroup: 'kind' in source ? source.exclusive_group ?? '' : '',
    stopAll: 'kind' in source && source.stop_further_processing,
    stopScope: 'kind' in source && source.stop_scope_processing
  }
}
export function campaignWithPolicy(source: Rule | PricingOffer, policy: CampaignPolicy): Rule | PricingOffer {
  if (!policy.priority.trim() || !Number.isInteger(Number(policy.priority))) throw new Error('Enter a whole-number priority.')
  if (!('kind' in source)) return pricingOfferSchema.parse({ ...source, priority: Number(policy.priority) })
  const next = { ...source, priority: Number(policy.priority), scope: policy.scope,
    stop_further_processing: policy.stopAll, stop_scope_processing: policy.stopScope }
  if (policy.stacking) next.stacking_mode = policy.stacking
  else delete next.stacking_mode
  if (policy.exclusiveGroup.trim()) next.exclusive_group = policy.exclusiveGroup.trim()
  else delete next.exclusive_group
  return managedRulesSchema.parse([next])[0]!
}

/** A promotion with its scope replaced; `scope` without `store_view_ids` means whole websites. */
export function withScope<T extends Scoped>(promotion: T, scope: Scoped | undefined): T {
  if (!scope || !scope.website_ids) return promotion
  const { website_ids: _websites, store_view_ids: _views, ...rest } = promotion
  return { ...rest, ...scope } as T
}
