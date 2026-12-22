import { percentOfMinor, type MoneyUnits } from '../engine/money'
import { AppError } from '../errors'
import type { EnginePromotion, PromotionEngineItem, PromotionSelector } from './types'

export type Reduction = Extract<EnginePromotion['benefit'], { type: 'BUY_X_GET_Y' }>['discount']
/** Mutable per-line state while cart benefits are applied. Money is in integer minor units. */
/** A cart line during evaluation: `unit` is the Commerce unit price; `remaining` and `capacity` shrink as discounts apply. */
export type WorkLine = { item: PromotionEngineItem; unit: number; remaining: number; capacity: number }

export const sum = (values: Iterable<number>): number => {
  let total = 0
  for (const value of values) {
    total += value
    if (!Number.isSafeInteger(total)) throw new AppError('PROMOTION_ENGINE_ARITHMETIC_OVERFLOW', 'Promotion Engine monetary arithmetic overflow')
  }
  return total
}
export const multiply = (a: number, b: number): number => {
  const value = a * b
  if (!Number.isSafeInteger(value)) throw new AppError('PROMOTION_ENGINE_ARITHMETIC_OVERFLOW', 'Promotion Engine monetary arithmetic overflow')
  return value
}
export const percent = (value: number, rate: number): number => percentOfMinor(value, rate)
export const matches = (item: PromotionEngineItem, selector?: PromotionSelector): boolean => !selector || (
  (!selector.skus?.length || selector.skus.includes(item.sku))
  && (!selector.categoryIds?.length || !!item.categoryIds?.some(id => selector.categoryIds!.includes(id)))
  && (!selector.attributes || Object.entries(selector.attributes).every(([key, value]) => item.attributes?.[key] === value))
)

export function selectUnits(lines: readonly WorkLine[], limit: number, selection: 'CHEAPEST' | 'MOST_EXPENSIVE' | 'INPUT_ORDER'): Map<string, number> {
  const sorted = selection === 'INPUT_ORDER' ? [...lines] : [...lines].sort((a, b) =>
    (selection === 'MOST_EXPENSIVE' ? b.unit - a.unit : a.unit - b.unit)
    || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))
  const selected = new Map<string, number>()
  for (const line of sorted) {
    const count = Math.min(limit, line.item.quantity)
    if (count) selected.set(line.item.id, count)
    limit -= count
    if (!limit) break
  }
  return selected
}

export function reduction(value: Reduction, line: WorkLine, quantity: number, original: boolean, money: MoneyUnits): number {
  // Partial-unit selections receive their proportional remaining line value.
  // The final allocator conserves minor units and enforces the full line's capacity.
  const basis = original && value.type === 'PERCENT' ? multiply(line.unit, quantity)
    : Number(BigInt(line.remaining) * BigInt(quantity) / BigInt(line.item.quantity))
  if (value.type === 'PERCENT') return percent(basis, value.value)
  if (value.type === 'FIXED') return Math.min(basis, multiply(money.toMinor(value.value), quantity))
  return Math.max(0, basis - multiply(money.toMinor(value.value), quantity))
}
