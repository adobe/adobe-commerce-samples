import * as z from 'zod'
import { managerStateSchema, type ManagerState } from '../../src/types/management'
import type { Rule } from '../../src/types/rules'
import { bogoSummary, gwpSummary, nextOrderSummary, offerDefinitions, type PricingOffer } from '../../src/types/offers'
import { commerceConnectionSchema, commerceOptionSchema, commerceSearchResultSchema, type CommerceEntity } from '../../src/types/commerce-data'
import { couponRequestSchema, couponResponseSchema, type CouponRequest } from '../../src/types/coupons'
import { dashboardResponseSchema } from '../../src/types/dashboard'

export interface ConnectionSettings {
  endpoint: string; apiKey: string; token: string; orgId: string
  getCredentials?: () => { token: string; orgId: string }
}

export async function requestManagement(settings: ConnectionSettings, body: object): Promise<unknown> {
  const url = new URL(settings.endpoint)
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Use an HTTPS management action URL without embedded credentials.')
  }
  const { token, orgId } = settings.getCredentials ? settings.getCredentials() : settings
  if (!token || !settings.apiKey) throw new Error('An Adobe IMS access token and client API key are required.')
  if (!orgId.trim()) throw new Error('An Adobe IMS organization ID is required.')
  const result = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(65000),
    headers: {
      'x-gw-ims-org-id': orgId.trim(),
      'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'x-api-key': settings.apiKey
    }, body: JSON.stringify(body)
  })
  let data: unknown
  try { data = await result.json() }
  catch { throw new Error(`Management action returned an invalid JSON response (HTTP ${result.status}).`) }
  if (!result.ok) {
    const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
      ? data.error : data && typeof data === 'object' && 'message' in data && typeof data.message === 'string'
        ? data.message : `Management action returned HTTP ${result.status}.`
    throw new Error(message)
  }
  return data
}
export const managementRequest = async (settings: ConnectionSettings, body: object): Promise<ManagerState> =>
  managerStateSchema.parse(await requestManagement(settings, body))
export const couponRequest = async (settings: ConnectionSettings, body: CouponRequest) =>
  couponResponseSchema.parse(await requestManagement(settings, couponRequestSchema.parse(body)))
export const dashboardRequest = async (settings: ConnectionSettings) =>
  dashboardResponseSchema.parse(await requestManagement(settings, { operation: 'dashboard' }))
export const commerceStatus = async (settings: ConnectionSettings) =>
  commerceConnectionSchema.parse(await requestManagement(settings, { operation: 'commerceStatus' }))
export const commerceSearch = async (settings: ConnectionSettings, entity: CommerceEntity, query: string, page = 1, ids?: string[]) =>
  commerceSearchResultSchema.parse(await requestManagement(settings, { operation: 'commerceSearch', entity, query, page, pageSize: ids ? 100 : 25, ids }))
export const productVariants = async (settings: ConnectionSettings, sku: string) =>
  z.object({ items: z.array(commerceOptionSchema) }).parse(await requestManagement(settings, { operation: 'productVariants', sku })).items

export function lifecycle(rule: Pick<Rule, 'status' | 'valid_from' | 'valid_to'>, now = Date.now()): string {
  if (rule.status === 'DRAFT') return 'Draft'
  if (rule.status === 'ARCHIVED') return 'Archived'
  if (rule.status === 'EXPIRED' || Date.parse(rule.valid_to) <= now) return 'Ended'
  if (Date.parse(rule.valid_from) > now) return 'Scheduled'
  return 'Within window'
}

export function discountLabel(rule: Rule | PricingOffer, currency: string): string {
  if ('type' in rule) {
    if (rule.type === 'FREE_SHIPPING') return `Free shipping over ${currency} ${rule.minimum_subtotal.toFixed(2)}`
    if (rule.type === 'NEXT_ORDER') return nextOrderSummary(rule, value => `${currency ? `${currency} ` : ''}${value.toFixed(2)}`)
    if (rule.type === 'GWP') return gwpSummary(rule, value => `${currency ? `${currency} ` : ''}${value.toFixed(2)}`)
    if (rule.type === 'BOGO') {
      return bogoSummary(rule, value => `${currency ? `${currency} ` : ''}${value.toFixed(2)}`, rule.reward_skus
        ? `of ${rule.reward_skus.length === 1 ? rule.reward_skus[0] : `${rule.reward_skus.length} reward products`}` : undefined)
    }
    if (rule.type === 'UOM_TIER' || rule.type === 'FAMILY_VOLUME') return `${rule.tiers.length} quantity tier${rule.tiers.length === 1 ? '' : 's'}`
    if (rule.type === 'B2B_CONTRACT') return `${currency} ${rule.unit_price.toFixed(2)} / sales UOM`
    if (rule.type === 'HAZARDOUS_FEE') return `${currency} ${rule.amount.toFixed(2)} / sales UOM`
    if (rule.type === 'PALLET_FEE') return `${currency} ${rule.amount.toFixed(2)} / ${rule.pallet_units} base units`
    if (rule.type === 'MOQ') return `Minimum ${rule.minimum_quantity} sales UOM`
    if (rule.type === 'CASE_PACK') return `Multiples of ${rule.pack_size}`
    if (rule.type === 'MAP') return `Floor ${currency} ${rule.minimum_price.toFixed(2)}`
    return offerDefinitions[rule.type].label
  }
  const amount = (value: number) => `${currency ? `${currency} ` : ''}${value.toFixed(2)}`
  const cap = rule.maximum_discount === undefined ? '' : `, up to ${amount(rule.maximum_discount)}`
  if (rule.kind === 'PERCENT') return `${rule.value}% off${cap}`
  if (rule.kind === 'MILESTONE') return `${rule.milestones.length} spend tier${rule.milestones.length === 1 ? '' : 's'}`
  if (rule.kind === 'QUANTITY_TIERS') return `${rule.quantity_tiers?.length ?? 0} quantity tier${(rule.quantity_tiers?.length ?? 0) === 1 ? '' : 's'}`
  if (rule.kind === 'PRODUCT_SET') return rule.set_discount_type === 'SET_PRICE' ? `Set for ${amount(rule.value)}` : `${rule.value}% off set`
  if (rule.kind === 'GROUP_PRICE') return `Any ${rule.group_size ?? 2} for ${amount(rule.value)}`
  if (rule.kind === 'STEP') return `${amount(rule.value)} off every ${amount(rule.step_amount ?? 0)}${cap}`
  return `${amount(rule.value)} off`
}

export const sameRule = (left: Rule | PricingOffer, right: Rule | PricingOffer) => JSON.stringify(left) === JSON.stringify(right)

export function targetingLabel(rule: Rule): string {
  const skuCount = rule.kind === 'PRODUCT_SET' ? (rule.set_items?.length ?? 0) : rule.skus.length
  const products = [
    skuCount ? `${skuCount} SKU${skuCount === 1 ? '' : 's'}` : '',
    rule.category_ids.length ? `${rule.category_ids.length} categor${rule.category_ids.length === 1 ? 'y' : 'ies'}` : ''
  ].filter(Boolean)
  const audience = [
    rule.customer_groups.length ? `${rule.customer_groups.length} customer group${rule.customer_groups.length === 1 ? '' : 's'}` : '',
    rule.customer_ids.length ? `${rule.customer_ids.length} customer${rule.customer_ids.length === 1 ? '' : 's'}` : ''
  ].filter(Boolean)
  return `${products.join(' or ') || 'All products'}${audience.length ? ` | ${audience.join(' or ')}` : ''}`
}

export function localDateTime(iso: string): string {
  const date = new Date(iso)
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}
