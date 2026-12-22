import * as z from 'zod'
import { scopeFields } from './scope'

const money = z.number().finite().min(0).max(1_000_000_000)
const quantity = z.number().finite().positive().max(1000000000)
const common = {
  id: z.string().min(1).max(100), description: z.string().min(1).max(500),
  status: z.enum(['DRAFT', 'SCHEDULED', 'ACTIVE', 'EXPIRED', 'ARCHIVED']),
  valid_from: z.iso.datetime({ offset: true }), valid_to: z.iso.datetime({ offset: true }),
  priority: z.number().int(), skus: z.array(z.string().min(1)).max(10000).default([]),
  requires_redemption: z.boolean().default(false),
  ...scopeFields
}
const targeted = { ...common, skus: z.array(z.string().min(1)).min(1).max(10000) }
const tiers = z.array(z.object({ minimum_units: quantity, unit_price: money }).strict()).min(1).max(100)

export const offerDefinitions = {
  BOGO: { label: 'Buy X, get Y', group: 'Item discounts', help: 'Buy units of some products to get units of the same or different products free or discounted, shown as item-level savings.' },
  UOM_TIER: { label: 'UOM quantity tiers', group: 'Unit pricing', help: 'Quantity thresholds and prices per sales UOM (each, case or pallet).' },
  FAMILY_VOLUME: { label: 'Product-family volume pricing', group: 'Unit pricing', help: 'Aggregate family quantities in base units; tier prices are per base unit.' },
  B2B_CONTRACT: { label: 'B2B company contract', group: 'Unit pricing', help: 'Company-specific unit prices, with store-configured contract arbitration.' },
  HAZARDOUS_FEE: { label: 'Hazardous packaging fee', group: 'Fees', help: 'A positive fee per sales unit for selected SKUs.' },
  PALLET_FEE: { label: 'Pallet handling surcharge', group: 'Fees', help: 'A positive fee for each started pallet of base units, per quote line.' },
  MOQ: { label: 'Minimum order quantity', group: 'Safeguards', help: 'Reject additions below the selected SKU minimum (observer verification required).' },
  CASE_PACK: { label: 'Case-pack quantity snapping', group: 'Safeguards', help: 'Round additions up to a case-pack multiple when the store policy is enabled.' },
  MAP: { label: 'Minimum advertised price guard', group: 'Safeguards', help: 'Reject additions below the catalog MAP floor; protect repricing and cart discounts (observer verification required).' },
  GWP: { label: 'Gift with purchase', group: 'Item discounts', help: 'Qualifying purchases earn a free gift (or choice of bonus products) in the cart, verified at checkout and order placement.' },
  FREIGHT_CREDIT: { label: 'Freight-density credit', group: 'Needs integration', help: 'Requires authoritative weight/volume inputs, an agreed formula and a totals-credit adapter.' },
  PAYMENT_REBATE: { label: 'Payment-terms rebate', group: 'Needs integration', help: 'Requires trusted payment-terms eligibility and a supported totals-discount adapter.' },
  SHIPPING: { label: 'Shipping discount / free shipping', group: 'Needs integration', help: 'Retired: use Free shipping over a threshold.' },
  FREE_SHIPPING: { label: 'Free shipping over a threshold', group: 'Shipping', help: 'Ship free when the cart subtotal after all other discounts reaches an amount. Every shipping method shows the free rate.' },
  NEXT_ORDER: { label: 'Next-order reward', group: 'Post-purchase rewards', help: 'Qualifying orders earn a single-use voucher code for a future order within a validity window.' },
  SINGLE_USE_COUPON: { label: 'Single-use coupon', group: 'Needs integration', help: 'Requires trusted coupon input and atomic order-time reservation, commit and release.' },
  FREQUENCY_CAP: { label: 'Customer frequency cap', group: 'Needs integration', help: 'Requires trusted customer identity and an atomic redemption ledger tied to order events.' }
} as const
export type OfferType = keyof typeof offerDefinitions
export const isOfferType = (value: string): value is OfferType => Object.prototype.hasOwnProperty.call(offerDefinitions, value)
export const integrationRequired = (type: OfferType) => offerDefinitions[type].group === 'Needs integration'
/** Offer types Commerce applies natively; the app keeps a Commerce rule in step with the offer when it is saved. */
export const nativeOfferType = (type: OfferType) => type === 'FREE_SHIPPING'
/**
 * Types that need product data Commerce does not send at checkout (UOM, family, cost, case packs) or that
 * Commerce owns natively (quantity rules, MAP, fees). Existing records stay readable and can only be archived.
 */
const REMOVED_OFFER_TYPES: ReadonlySet<OfferType> = new Set<OfferType>([
  'UOM_TIER', 'FAMILY_VOLUME', 'B2B_CONTRACT', 'PAYMENT_REBATE', 'HAZARDOUS_FEE', 'PALLET_FEE', 'MOQ', 'CASE_PACK', 'MAP', 'SHIPPING'
])
export const removedOfferType = (type: OfferType) => REMOVED_OFFER_TYPES.has(type)

type BogoOffer = Extract<PricingOffer, { type: 'BOGO' }>
/** Discount on one reward unit priced `unitPrice`; never more than the unit's price. */
export function bogoRewardDiscount(offer: Pick<BogoOffer, 'reward_type' | 'reward_percent' | 'reward_amount'>, unitPrice: number): number {
  if (offer.reward_type === 'AMOUNT_OFF') return Math.min(unitPrice, offer.reward_amount ?? 0)
  if (offer.reward_type === 'FIXED_PRICE') return Math.max(0, unitPrice - (offer.reward_amount ?? unitPrice))
  return unitPrice * (offer.reward_percent ?? 100) / 100
}

/** "Buy 2, get 1 for $9.99 (limit 2), up to $50.00". `rewards` names cross-product rewards, e.g. "reward item". */
export function bogoSummary(offer: BogoOffer, format: (value: number) => string, rewards?: string): string {
  const reward = offer.reward_type === 'AMOUNT_OFF' ? `${format(offer.reward_amount ?? 0)} off`
    : offer.reward_type === 'FIXED_PRICE' ? `for ${format(offer.reward_amount ?? 0)}`
      : (offer.reward_percent ?? 100) >= 100 ? 'free' : `${offer.reward_percent}% off`
  const across = offer.pool_across_products
    ? ` (${offer.selection === 'MOST_EXPENSIVE' ? 'most expensive' : 'cheapest'} across selected products)`
    : ''
  const limit = offer.maximum_rewards === undefined ? '' : ` (limit ${offer.maximum_rewards})`
  const cap = offer.maximum_discount === undefined ? '' : `, up to ${format(offer.maximum_discount)}`
  return `Buy ${offer.buy}, get ${offer.free}${rewards ? ` ${rewards}` : ''} ${reward}${across}${limit}${cap}`
}

type GwpOffer = Extract<PricingOffer, { type: 'GWP' }>
export function gwpGiftSkus(offer: Pick<GwpOffer, 'gift_sku' | 'gift_skus'>): string[] {
  return offer.gift_skus?.length ? [...offer.gift_skus] : [offer.gift_sku]
}
export function gwpSummary(offer: GwpOffer, format: (value: number) => string): string {
  const gifts = gwpGiftSkus(offer)
  const giftLabel = gifts.length > 1 ? `choice of ${gifts.length} bonus gifts` : gifts[0]!
  const min = offer.minimum_subtotal > 0 ? ` on orders of ${format(offer.minimum_subtotal)}+` : ''
  return `Buy ${offer.buy_quantity}${min}, get ${offer.gift_quantity} free (${giftLabel})`
}

type NextOrderOffer = Extract<PricingOffer, { type: 'NEXT_ORDER' }>
export function nextOrderSummary(offer: NextOrderOffer, format: (value: number) => string): string {
  const reward = offer.reward_type === 'AMOUNT_OFF' ? `${format(offer.reward_value)} off` : `${offer.reward_value}% off`
  const min = offer.minimum_subtotal > 0 ? ` on orders of ${format(offer.minimum_subtotal)}+` : ''
  const redeemMin = offer.redeem_minimum_subtotal > 0 ? ` (min ${format(offer.redeem_minimum_subtotal)} to redeem)` : ''
  return `Earn ${reward} next order${min}, valid ${offer.validity_days} days${redeemMin}`
}

export const pricingOfferSchema = z.discriminatedUnion('type', [
  z.object({
    ...targeted, type: z.literal('BOGO'), buy: z.number().int().positive().max(100000), free: z.number().int().positive().max(100000),
    // Cross-product rewards: buying `buy` units of `skus` discounts `free` units of these products. Absent = same product.
    reward_skus: z.array(z.string().min(1)).min(1).max(10000).optional(),
    /** Pool all eligible units across `skus` and reward cheapest/most expensive (P4). */
    pool_across_products: z.boolean().optional(),
    selection: z.enum(['CHEAPEST', 'MOST_EXPENSIVE']).optional(),
    /** How reward units are priced: percent off (default), an amount off each unit, or a fixed unit price. */
    reward_type: z.enum(['PERCENT', 'AMOUNT_OFF', 'FIXED_PRICE']).optional(),
    reward_percent: z.number().min(1).max(100).optional(),
    reward_amount: money.optional(),
    /** Most reward units per order. */
    maximum_rewards: z.number().int().positive().max(100000).optional(),
    /** Most the offer can take off one order. */
    maximum_discount: money.positive().optional()
  }).strict(),
  z.object({ ...targeted, type: z.literal('UOM_TIER'), tiers }).strict(),
  z.object({ ...common, type: z.literal('FAMILY_VOLUME'), family_id: z.string().min(1), tiers }).strict(),
  z.object({ ...targeted, type: z.literal('B2B_CONTRACT'), company_id: z.string().min(1), unit_price: money }).strict(),
  z.object({ ...targeted, type: z.literal('HAZARDOUS_FEE'), amount: money }).strict(),
  z.object({ ...targeted, type: z.literal('PALLET_FEE'), amount: money, pallet_units: z.number().int().positive().max(1000000000) }).strict(),
  z.object({ ...targeted, type: z.literal('MOQ'), minimum_quantity: quantity }).strict(),
  z.object({ ...targeted, type: z.literal('CASE_PACK'), pack_size: z.number().int().positive().max(100000) }).strict(),
  z.object({ ...targeted, type: z.literal('MAP'), minimum_price: money }).strict(),
  z.object({
    ...common, type: z.literal('GWP'), gift_sku: z.string().min(1),
    gift_skus: z.array(z.string().min(1)).min(1).max(100).optional(),
    buy_quantity: quantity.default(1), gift_quantity: quantity.default(1),
    minimum_subtotal: money.default(0)
  }).strict(),
  z.object({
    ...common, type: z.literal('FREIGHT_CREDIT'), eligibility_definition: z.string().min(1).max(4000),
    density_unit: z.enum(['KG_PER_M3', 'LB_PER_FT3']), amount: money, maximum_credit: money
  }).strict(),
  z.object({
    ...common, type: z.literal('PAYMENT_REBATE'), payment_terms: z.string().min(1),
    eligibility_definition: z.string().min(1).max(4000), percent: z.number().min(0).max(100), maximum_credit: money
  }).strict(),
  z.object({ ...common, type: z.literal('FREE_SHIPPING'), minimum_subtotal: money.positive() }).strict(),
  z.object({
    ...common, type: z.literal('NEXT_ORDER'),
    reward_type: z.enum(['PERCENT', 'AMOUNT_OFF']),
    reward_value: money.positive(),
    validity_days: z.number().int().positive().max(365).default(30),
    minimum_subtotal: money.default(0),
    redeem_minimum_subtotal: money.default(0),
    maximum_rewards_per_customer: z.number().int().positive().max(1000).optional()
  }).strict(),
  z.object({ ...common, type: z.literal('SHIPPING'), percent: z.number().min(0).max(100), minimum_subtotal: money }).strict(),
  z.object({ ...common, type: z.literal('SINGLE_USE_COUPON'), coupon_code: z.string().min(1), promotion_id: z.string().min(1), reservation_seconds: z.number().int().min(1).max(86400) }).strict(),
  z.object({ ...common, type: z.literal('FREQUENCY_CAP'), promotion_id: z.string().min(1), maximum_uses: z.number().int().positive(), window_days: z.number().int().positive() }).strict()
]).superRefine((offer, ctx) => {
  if (offer.requires_redemption && (offer.type !== 'BOGO' || !['DRAFT', 'ARCHIVED'].includes(offer.status))) {
    ctx.addIssue({ code: 'custom', path: ['requires_redemption'], message: 'Only draft or archived BOGO offers support coupon authoring; checkout redemption is not enabled.' })
  }
  if (offer.type === 'BOGO' && offer.pool_across_products && offer.reward_skus) {
    ctx.addIssue({ code: 'custom', path: ['pool_across_products'], message: 'Across-selected-products mode cannot be combined with separate reward products.' })
  }
  if (offer.type === 'BOGO' && offer.reward_skus) {
    const qualifying = new Set(offer.skus)
    if (offer.reward_skus.some(sku => qualifying.has(sku))) {
      ctx.addIssue({ code: 'custom', path: ['reward_skus'], message: 'Reward products must differ from the products customers buy.' })
    }
    if (new Set(offer.reward_skus).size !== offer.reward_skus.length) {
      ctx.addIssue({ code: 'custom', path: ['reward_skus'], message: 'Each reward product may be listed only once.' })
    }
  }
  if (offer.type === 'GWP') {
    const gifts = new Set(gwpGiftSkus(offer))
    if (offer.skus.some(sku => gifts.has(sku))) {
      ctx.addIssue({ code: 'custom', path: ['gift_sku'], message: 'Gift products must differ from qualifying products.' })
    }
    if (offer.gift_skus && new Set(offer.gift_skus).size !== offer.gift_skus.length) {
      ctx.addIssue({ code: 'custom', path: ['gift_skus'], message: 'Each bonus gift SKU may appear only once.' })
    }
  }
  if (offer.type === 'NEXT_ORDER') {
    if (offer.requires_redemption) {
      ctx.addIssue({ code: 'custom', path: ['requires_redemption'], message: 'Next-order rewards earn automatically on qualifying orders and issue a voucher code.' })
    }
    if (offer.reward_type === 'PERCENT' && offer.reward_value > 100) {
      ctx.addIssue({ code: 'custom', path: ['reward_value'], message: 'Percentage reward cannot exceed 100.' })
    }
  }
  if (offer.type === 'FREE_SHIPPING' && offer.store_view_ids) {
    ctx.addIssue({ code: 'custom', path: ['store_view_ids'], message: 'Free shipping applies to whole websites; Commerce cannot limit it to store views.' })
  }
  if (offer.type === 'FREE_SHIPPING' && offer.skus.length) {
    ctx.addIssue({ code: 'custom', path: ['skus'], message: 'Free shipping applies to the whole cart.' })
  }
  if (offer.type === 'BOGO') {
    const amountReward = offer.reward_type === 'AMOUNT_OFF' || offer.reward_type === 'FIXED_PRICE'
    if (amountReward !== (offer.reward_amount !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['reward_amount'], message: 'An amount-off or fixed-price reward needs, and only it takes, a reward amount.' })
    }
    if (amountReward && offer.reward_percent !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['reward_percent'], message: 'A reward percent applies only to percent-off rewards.' })
    }
  }
  if (Date.parse(offer.valid_to) <= Date.parse(offer.valid_from)) {
    ctx.addIssue({ code: 'custom', path: ['valid_to'], message: 'End date must be after the start date.' })
  }
  if (integrationRequired(offer.type) && !['DRAFT', 'ARCHIVED'].includes(offer.status)) {
    ctx.addIssue({ code: 'custom', path: ['status'], message: `${offerDefinitions[offer.type].label} cannot activate: ${offerDefinitions[offer.type].help}` })
  }
  if ('tiers' in offer && new Set(offer.tiers.map(tier => tier.minimum_units)).size !== offer.tiers.length) {
    ctx.addIssue({ code: 'custom', path: ['tiers'], message: 'Tier quantity thresholds must be unique.' })
  }
  if (new Set(offer.skus).size !== offer.skus.length) {
    ctx.addIssue({ code: 'custom', path: ['skus'], message: 'Each SKU may appear only once.' })
  }
})
export type PricingOffer = z.infer<typeof pricingOfferSchema>
export const pricingOffersSchema = z.array(pricingOfferSchema).max(10000).superRefine((offers, ctx) => {
  if (new Set(offers.map(offer => offer.id)).size !== offers.length) {
    ctx.addIssue({ code: 'custom', message: 'Offer IDs must be unique.' })
  }
})
