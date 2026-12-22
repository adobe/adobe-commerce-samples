import * as z from 'zod'
import type { AdobeCommerceHttpClient } from '@adobe/aio-commerce-sdk/api'
import type { RuntimeParams } from '../types/webhooks'
import type { PricingOffer } from '../types/offers'
import { commerceDataClient } from './commerce-data'
import { ManagementError } from './management-error'
import { nativeCatalogWebsite, nativeRequest, parseNative } from './native-catalog'

/**
 * Free-shipping offers are authored and published like every other cart promotion. Commerce applies free
 * shipping itself, so each offer is mirrored to a native cart price rule that every carrier honours; checkout
 * makes no app call. The rule is an implementation detail kept in step on save and never edited by merchants.
 */
type FreeShippingOffer = Extract<PricingOffer, { type: 'FREE_SHIPPING' }>

const COMBINE = 'Magento\\SalesRule\\Model\\Rule\\Condition\\Combine'
const ADDRESS = 'Magento\\SalesRule\\Model\\Rule\\Condition\\Address'
// "For matching items only" with no item conditions marks every item free, which every carrier honours.
// "For shipment with matching items" only surfaces through the separate Free Shipping carrier.
const EVERY_ITEM = '1'
const PAGE_SIZE = 200
const MARKER = /\[commerce-promotions:([^\]]+)\]/
/** Bump when the Commerce rule shape changes so saved promotions are re-synced on the next admin load. */
export const FREE_SHIPPING_RULE_FORMAT = 3

const nativeRule = z.object({
  rule_id: z.number().int().positive(), description: z.string().nullish(), website_ids: z.array(z.number().int().positive())
}).passthrough()
type NativeRule = z.infer<typeof nativeRule>

const marker = (offerId: string) => `[commerce-promotions:${offerId}]`
const offerIdOf = (rule: NativeRule) => rule.description?.match(MARKER)?.[1]
const utcDay = (time: number) => new Date(time).toISOString().slice(0, 10)

export const isFreeShipping = (offer: PricingOffer): offer is FreeShippingOffer => offer.type === 'FREE_SHIPPING'

/** Archived offers have no Commerce rule; other states keep one whose activation follows the offer. */
const mirrored = (offer: FreeShippingOffer) => offer.status !== 'ARCHIVED'
const enabled = (offer: FreeShippingOffer, now: number) =>
  (offer.status === 'ACTIVE' || offer.status === 'SCHEDULED') && Date.parse(offer.valid_to) > now

/** The complete Commerce rule for an offer. Commerce schedules by day in the store timezone. */
export function nativeFreeShippingRule(offer: FreeShippingOffer, homeWebsiteId: number, customerGroups: number[], now: number) {
  // Promotions without chosen websites belong to the app's own website, as before scopes existed.
  const websiteIds = offer.website_ids ? offer.website_ids.map(Number) : [homeWebsiteId]
  return {
    name: offer.description,
    description: `Free shipping managed by Commerce Promotions; edit it in the Promotions app. ${marker(offer.id)}`,
    is_active: enabled(offer, now), website_ids: websiteIds, customer_group_ids: customerGroups,
    coupon_type: 'NO_COUPON', uses_per_customer: 0, simple_action: 'by_percent', discount_amount: 0,
    discount_qty: 0, discount_step: 0, apply_to_shipping: false, stop_rules_processing: false,
    simple_free_shipping: EVERY_ITEM, sort_order: offer.priority < 0 ? 0 : offer.priority,
    from_date: utcDay(Date.parse(offer.valid_from)), to_date: utcDay(Date.parse(offer.valid_to) - 1),
    condition: { condition_type: COMBINE, aggregator_type: 'all', value: '1', conditions: [
      // The checkout webhook sets this after applying every promotion, so the threshold sees all discounts.
      { condition_type: ADDRESS, attribute_name: 'base_subtotal_with_discount', operator: '>=', value: String(offer.minimum_subtotal) }
    ] }
  }
}

async function managedRules(client: AdobeCommerceHttpClient): Promise<NativeRule[]> {
  const rules: NativeRule[] = []
  for (let page = 1; ; page++) {
    const result = parseNative(z.object({ items: z.array(z.unknown()), total_count: z.number().int().nonnegative() }),
      await nativeRequest(client, 'get', 'salesRules/search', undefined, new URLSearchParams({
        'searchCriteria[filterGroups][0][filters][0][field]': 'description',
        'searchCriteria[filterGroups][0][filters][0][value]': '%[commerce-promotions:%',
        'searchCriteria[filterGroups][0][filters][0][condition_type]': 'like',
        'searchCriteria[pageSize]': String(PAGE_SIZE), 'searchCriteria[currentPage]': String(page)
      })))
    rules.push(...result.items.map(item => parseNative(nativeRule, item)).filter(rule => offerIdOf(rule)))
    if (page * PAGE_SIZE >= result.total_count) return rules
  }
}

async function allCustomerGroups(client: AdobeCommerceHttpClient): Promise<number[]> {
  const page = parseNative(z.object({ items: z.array(z.object({ id: z.number().int().nonnegative() })) }),
    await nativeRequest(client, 'get', 'customerGroups/search', undefined, new URLSearchParams({ 'searchCriteria[pageSize]': '1000' })))
  const ids = [...new Set(page.items.map(group => group.id))].sort((a, b) => a - b)
  if (!ids.length) throw new ManagementError(502, 'Commerce returned no customer groups. Free shipping was not updated.')
  return ids
}

/**
 * Makes this store's Commerce free-shipping rules match the saved offers: creates or updates one rule per
 * non-archived offer and deletes rules whose offer was archived or removed. Idempotent, so saving again
 * after a failure finishes the job.
 */
export async function syncFreeShipping(params: RuntimeParams, offers: readonly PricingOffer[], now = Date.now()): Promise<void> {
  const { client, connection } = await commerceDataClient(params)
  const websiteId = await nativeCatalogWebsite(client, params, connection.storeCode)
  // This app's rules: on its own website, or for any of its promotions (which may target other websites).
  const known = new Set(offers.map(offer => offer.id))
  const existing = (await managedRules(client)).filter(rule => rule.website_ids.includes(websiteId) || known.has(offerIdOf(rule)!))
  const desired = new Map(offers.filter(isFreeShipping).filter(mirrored).map(offer => [offer.id, offer]))
  const groups = desired.size ? await allCustomerGroups(client) : []
  const seen = new Set<string>()
  for (const rule of existing) {
    const offer = desired.get(offerIdOf(rule)!)
    if (!offer || seen.has(offer.id)) {
      await nativeRequest(client, 'delete', `salesRules/${rule.rule_id}`)
      continue
    }
    seen.add(offer.id)
    await nativeRequest(client, 'put', `salesRules/${rule.rule_id}`, { rule: nativeFreeShippingRule(offer, websiteId, groups, now) })
  }
  for (const offer of desired.values()) {
    if (!seen.has(offer.id)) await nativeRequest(client, 'post', 'salesRules', { rule: nativeFreeShippingRule(offer, websiteId, groups, now) })
  }
}
