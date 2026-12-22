import type { TotalsExecutePayload, Patch, DiscountResult } from '../types/webhooks'
import { AppError } from '../errors'
import type { EvaluationContext } from '../runtime/webhook'
import { lineSkus } from './product-facts'
import { currencyFormatter } from './money'
import { promotionEngineTotals } from './promotion-engine-adapter'
import type { Scope } from '../types/rules'

export interface AppliedRule {
  id: string; description: string; discount: number; scope: Scope
  placement: 'ITEM' | 'CART'; allocations: Map<string, number>
}

export interface TotalsPricingResult {
  patches: Patch[]
  applied: AppliedRule[]
  result?: DiscountResult
  /** Spend each cart promotion was measured against (minor units). */
  bases?: ReadonlyMap<string, number>
}

export interface TotalsPricingInput {
  quote: Pick<TotalsExecutePayload['quote'], 'store_id' | 'base_currency_code' | 'customer_group_id' | 'customer_id' | 'company_id'>
  total: TotalsExecutePayload['total']
  shippingAssignment: TotalsExecutePayload['shippingAssignment']
}

/** SKUs of a totals payload, for the live product lookup. */
export const cartSkus = (payload: Pick<TotalsPricingInput, 'shippingAssignment'>) => lineSkus(payload.shippingAssignment.items)

function assertCart(payload: TotalsPricingInput, context: EvaluationContext): void {
  if (Number(payload.quote.store_id) !== (context.snapshot.storeViewId ?? context.snapshot.data.store_id)
    || payload.quote.base_currency_code !== context.snapshot.data.base_currency_code) throw new AppError('CART_CONTEXT_MISMATCH')
}

export function evaluateTotals(payload: TotalsExecutePayload, context: EvaluationContext): Patch[] {
  return evaluateTotalsDetailed(payload, context).patches
}

/**
 * Cart discounts from the checkout payload alone through the unified Promotion Engine pipeline.
 * Commerce's item prices already include native catalog price rules; this adds cart promotions on top.
 */
export function evaluateTotalsDetailed(
  payload: TotalsPricingInput, context: EvaluationContext
): TotalsPricingResult {
  assertCart(payload, context)
  const items = payload.shippingAssignment.items
  if (payload.total.base_discount_amount !== 0 || items.some(i => (i.base_discount_amount ?? 0) !== 0 || (i.discount_amount ?? 0) !== 0)) {
    throw new AppError('NATIVE_DISCOUNT_REQUIRES_ARBITRATION_ADAPTER')
  }
  const calculation = promotionEngineTotals(payload, context)
  if (calculation.applied.some(value => value.scope === 'SHIPPING') || context.snapshot.data.rules.some(rule => rule.scope === 'SHIPPING')) {
    throw new AppError('SHIPPING_ADAPTER_NOT_SUPPORTED')
  }
  const applied: AppliedRule[] = calculation.applied
    .filter(value => value.scope === 'CART' && (value.discount > 0 || context.authorizedPromotionIds?.has(value.id)))
    .map(value => ({
    id: value.id, description: value.description, discount: value.discount,
    scope: value.placement === 'ITEM' ? 'ITEM' : 'CART', placement: value.placement === 'ITEM' ? 'ITEM' : 'CART',
    allocations: value.allocations
  }))
  return { ...discountPatches(payload, context, applied), ...(calculation.bases ? { bases: calculation.bases } : {}) }
}

function discountPatches(
  payload: TotalsPricingInput, context: EvaluationContext, applied: AppliedRule[]
): TotalsPricingResult {
  const items = payload.shippingAssignment.items
  const totalDiscount = applied.reduce((sum, rule) => sum + rule.discount, 0)
  if (!totalDiscount) return { patches: [{ op: 'success' }], applied }
  const allocations = new Map<string, number>()
  for (const rule of applied) {
    for (const [id, discount] of rule.allocations) allocations.set(id, (allocations.get(id) ?? 0) + discount)
  }
  const money = context.snapshot.money
  const currency = context.snapshot.data.base_currency_code
  const format = currencyFormatter(currency)
  const currencyPrefix = items.some(item => money.toMinor(item.row_total) !== money.toMinor(item.base_row_total)) ? `${currency} ` : ''
  const description = applied.map(rule => `${rule.description} (${currencyPrefix}${format.format(money.fromMinor(rule.discount))})`).join('\n')
  const value: DiscountResult = {
    code: 'discount', base_discount: money.fromMinor(totalDiscount), discount_type: 'fixed',
    discount_description_array: [description],
    discount_rule_id_array: applied.map(r => r.id),
    discount_item_id_array: items.filter(i => (allocations.get(String(i.item_id)) ?? 0) > 0).map(i => String(i.item_id))
  }
  const patches: Patch[] = [{ op: 'replace', path: 'result', value }]
  let displayDiscount = 0
  items.forEach((item, index) => {
    const discount = allocations.get(String(item.item_id)) ?? 0
    if (!discount) return
    const display = money.toMinor(money.fromMinor(discount) * item.row_total / item.base_row_total)
    displayDiscount += display
    patches.push(
      { op: 'add', path: `shippingAssignment/items/${index}/base_discount_amount`, value: money.fromMinor(discount) },
      { op: 'add', path: `shippingAssignment/items/${index}/discount_amount`, value: money.fromMinor(display) }
    )
  })
  // Commerce decides free shipping after this hook, from the shipping address's subtotal-with-discount, which
  // it filled before the hook ran. Updating it makes free-shipping thresholds see every discount.
  if (shippingAddress(payload)) {
    const base = money.toMinor(payload.total.base_subtotal) + money.toMinor(payload.total.base_discount_amount) - totalDiscount
    const display = money.toMinor(payload.total.subtotal) + money.toMinor(payload.total.base_discount_amount) - displayDiscount
    patches.push(
      { op: 'add', path: 'shippingAssignment/shipping/address/base_subtotal_with_discount', value: money.fromMinor(Math.max(0, base)) },
      { op: 'add', path: 'shippingAssignment/shipping/address/subtotal_with_discount', value: money.fromMinor(Math.max(0, display)) }
    )
  }
  return { patches, applied, result: value }
}

/** True when Commerce sent the shipping address object this hook can update. */
function shippingAddress(payload: TotalsPricingInput): boolean {
  const shipping = (payload.shippingAssignment as { shipping?: { address?: unknown } }).shipping
  return !!shipping?.address && typeof shipping.address === 'object'
}
