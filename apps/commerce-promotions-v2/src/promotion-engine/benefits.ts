import { allocateCents } from '../engine/allocator'
import { stepDiscount } from '../engine/milestones'
import { AppError } from '../errors'
import type { MoneyUnits } from '../engine/money'
import type { EnginePromotion, PromotionEngineInput } from './types'
import { matches, multiply, percent, reduction, selectUnits, sum, type Reduction, type WorkLine } from './internals'

type Benefit = EnginePromotion['benefit']
export type CartBenefitType = Exclude<Benefit['type'], 'SHIPPING_FREE'>
type LegacyRule = NonNullable<PromotionEngineInput['legacyRules']>[number]

/** Everything a cart benefit handler may read, plus the request sink it writes to. */
export interface BenefitContext {
  readonly promotion: EnginePromotion
  readonly money: MoneyUnits
  /** Every cart line, including lines this promotion does not target. */
  readonly work: readonly WorkLine[]
  /** Lines matched by the promotion's target/exclude selectors. */
  readonly targetLines: readonly WorkLine[]
  /** Targeted lines still able to receive a discount at this priority. */
  readonly eligible: readonly WorkLine[]
  /** Units per line initially selected (all units, or the most expensive N). */
  readonly selected: ReadonlyMap<string, number>
  /** Cart subtotal at Commerce prices before cart discounts. */
  readonly subtotal: number
  /** A legacy MILESTONE or STEP rule mapped onto this FIXED/CART promotion, if any. */
  readonly legacyMilestone?: LegacyRule
  readonly checkBudget?: () => void
  /** Requests a discount for a line, clamped to its remaining value and discount capacity. */
  setRequest(line: WorkLine, value: number): void
  /** Requests an already-capped amount for a line. */
  request(lineId: string, value: number): void
  /** Applies a PERCENT/FIXED/TARGET_PRICE reduction to the given unit selection. */
  applyReduction(value: Reduction, selected: ReadonlyMap<string, number>): void
}

type Handler<K extends CartBenefitType> = (benefit: Extract<Benefit, { type: K }>, context: BenefitContext) => void

/**
 * Cart benefit handlers keyed by type. The mapped type makes this table exhaustive: a new
 * benefit type added to the schema fails type-checking until its handler is registered.
 */
export const cartBenefitHandlers: { readonly [K in CartBenefitType]: Handler<K> } = {
  PERCENT: (benefit, context) => context.applyReduction(benefit, context.selected),
  TARGET_PRICE: (benefit, context) => context.applyReduction(benefit, context.selected),

  FIXED(benefit, context) {
    const { eligible, selected, money } = context
    if (benefit.per === 'CART') {
      const rule = context.legacyMilestone
      const tier = rule?.kind === 'MILESTONE' ? [...rule.milestones].filter(value => context.subtotal >= money.toMinor(value.threshold))
        .sort((a, b) => b.threshold - a.threshold)[0] : undefined
      const basis = context.promotion.percentageBasis === 'ORIGINAL'
        ? sum(eligible.map(line => multiply(line.unit, selected.get(line.item.id) ?? 0)))
        : sum(eligible.map(line => Number(BigInt(line.remaining) * BigInt(selected.get(line.item.id) ?? 0) / BigInt(line.item.quantity))))
      const requested = rule?.kind === 'STEP' ? stepDiscount(rule, basis, money)
        : rule ? money.toMinor(tier?.discount ?? 0) : money.toMinor(benefit.value)
      const weights = eligible.map(line => ({
        id: line.item.id,
        weight: Math.min(line.capacity, Number(BigInt(line.remaining) * BigInt(selected.get(line.item.id) ?? 0) / BigInt(line.item.quantity)))
      }))
      for (const [id, value] of allocateCents(Math.min(requested, sum(weights.map(line => line.weight))), weights)) context.request(id, value)
      return
    }
    for (const line of eligible) {
      const count = Math.min(selected.get(line.item.id) ?? 0, benefit.maxQuantityPerLine ?? line.item.quantity)
      if (count) context.setRequest(line, multiply(money.toMinor(benefit.value), benefit.per === 'UNIT' ? count : 1))
    }
  },

  BOGO(benefit, context) {
    const { targetLines, eligible, selected, work, money } = context
    const bySku = new Map<string, WorkLine[]>()
    for (const line of targetLines) {
      if (!bySku.has(line.item.sku)) bySku.set(line.item.sku, [])
      bySku.get(line.item.sku)!.push(line)
    }
    const rewarded: WorkLine[] = []
    for (const lines of bySku.values()) {
      const free = Math.floor(sum(lines.map(line => line.item.quantity)) / (benefit.buy + benefit.free)) * benefit.free
      const available = lines.filter(line => eligible.includes(line))
        .map(line => ({ ...line, item: { ...line.item, quantity: selected.get(line.item.id) ?? 0 } })).filter(line => line.item.quantity)
      for (const [id, count] of selectUnits(available, free, 'CHEAPEST')) {
        const line = available.find(value => value.item.id === id)!
        if (count) rewarded.push({ ...line, item: { ...line.item, quantity: count } })
      }
    }
    // The per-order limit keeps the cheapest reward units across every product.
    const units = benefit.maxUnits === undefined ? new Map(rewarded.map(line => [line.item.id, line.item.quantity]))
      : selectUnits(rewarded, benefit.maxUnits, 'CHEAPEST')
    for (const [id, count] of units) {
      const original = work.find(value => value.item.id === id)!
      if (count) context.setRequest(original, reduction(benefit.discount ?? { type: 'PERCENT', value: 100 }, original, count, false, money))
    }
  },

  BUY_X_GET_Y(benefit, context) {
    const { promotion: p, work, targetLines, eligible, selected } = context
    const qualifiers = work.filter(line => matches(line.item, benefit.qualifier) && !(p.exclude && matches(line.item, p.exclude)))
    const overlaps = qualifiers.some(line => targetLines.includes(line))
    if (overlaps && benefit.overlap === 'DISALLOW') throw new AppError('PROMOTION_ENGINE_OVERLAPPING_QUALIFIER', `Overlapping qualifier and beneficiary: ${p.id}`, { details: { promotionId: p.id } })
    let sets: number
    let chosen: ReadonlyMap<string, number>
    if (overlaps) {
      // Reserve qualifier units deterministically before selecting beneficiary
      // units; shared units can never qualify and receive the same benefit.
      // Reserve from the opposite end of `benefit.selection` so the desired
      // cheapest or most-expensive units remain available as beneficiaries.
      const orderedQualifiers = benefit.selection === 'INPUT_ORDER' ? qualifiers : [...qualifiers].sort((a, b) =>
        (benefit.selection === 'CHEAPEST' ? b.unit - a.unit : a.unit - b.unit)
        || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))
      const maximum = Math.floor(sum(orderedQualifiers.map(line => line.item.quantity)) / benefit.buy)
      const feasible = (count: number) => {
        let needed = count * benefit.buy
        const reservedOverlap = new Map<string, number>()
        // Prefer qualifier-only units, including unselected units on a
        // partially selected line, rather than consuming beneficiary units.
        for (const line of orderedQualifiers) {
          const available = line.item.quantity - (selected.get(line.item.id) ?? 0)
          needed -= Math.min(needed, available)
        }
        for (const line of orderedQualifiers) {
          const reserved = Math.min(needed, selected.get(line.item.id) ?? 0)
          reservedOverlap.set(line.item.id, reserved)
          needed -= reserved
        }
        const available = eligible.map(line => ({
          ...line, item: { ...line.item, quantity: Math.max(0, (selected.get(line.item.id) ?? 0) - (reservedOverlap.get(line.item.id) ?? 0)) }
        })).filter(line => line.item.quantity)
        return { available, count: sum(available.map(line => line.item.quantity)) }
      }
      let low = 0; let high = benefit.repeat ? maximum : Math.min(1, maximum)
      while (low < high) {
        context.checkBudget?.()
        const middle = Math.ceil((low + high) / 2)
        if (feasible(middle).count >= middle * benefit.get) low = middle
        else high = middle - 1
      }
      sets = low
      chosen = selectUnits(feasible(sets).available, Math.min(sets * benefit.get, benefit.maxUnits ?? Infinity), benefit.selection)
    } else {
      sets = Math.min(Math.floor(sum(qualifiers.map(line => line.item.quantity)) / benefit.buy),
        Math.floor(sum(selected.values()) / benefit.get))
      if (!benefit.repeat) sets = Math.min(1, sets)
      const available = eligible.map(line => ({ ...line, item: { ...line.item, quantity: selected.get(line.item.id) ?? 0 } })).filter(line => line.item.quantity)
      chosen = selectUnits(available, Math.min(sets * benefit.get, benefit.maxUnits ?? Infinity), benefit.selection)
    }
    if (sets) context.applyReduction(benefit.discount, chosen)
  },

  PRODUCT_SET(benefit, context) {
    const { eligible, selected, money, promotion } = context
    if (!benefit.repeat && !benefit.quantities && benefit.setPrice === undefined && benefit.maxSets === undefined) {
      const set = benefit.skus.map(sku => eligible.find(line => line.item.sku === sku && (selected.get(line.item.id) ?? 0) > 0))
      if (set.every((line): line is WorkLine => !!line)) context.applyReduction(benefit.discount, new Map(set.map(line => [line.item.id, 1])))
      return
    }
    const reqQty = (sku: string) => benefit.quantities?.[sku] ?? 1
    let sets = benefit.repeat ? Infinity : 1
    if (benefit.maxSets !== undefined) sets = Math.min(sets, benefit.maxSets)
    for (const sku of benefit.skus) {
      const available = sum(eligible.filter(line => line.item.sku === sku).map(line => selected.get(line.item.id) ?? 0))
      sets = Math.min(sets, Math.floor(available / reqQty(sku)))
    }
    if (!Number.isFinite(sets) || sets <= 0) return
    const chosen = new Map<string, number>()
    for (const sku of benefit.skus) {
      const skuLines = eligible.filter(line => line.item.sku === sku && (selected.get(line.item.id) ?? 0) > 0)
        .map(line => ({ ...line, item: { ...line.item, quantity: selected.get(line.item.id) ?? 0 } }))
      for (const [id, count] of selectUnits(skuLines, sets * reqQty(sku), 'INPUT_ORDER')) {
        chosen.set(id, (chosen.get(id) ?? 0) + count)
      }
    }
    if (benefit.setPrice !== undefined) {
      const weights = eligible.flatMap(line => {
        const count = chosen.get(line.item.id) ?? 0
        if (!count) return []
        const basis = promotion.percentageBasis === 'ORIGINAL' ? multiply(line.unit, count)
          : Number(BigInt(line.remaining) * BigInt(count) / BigInt(line.item.quantity))
        const cap = Math.min(line.capacity, Number(BigInt(line.remaining) * BigInt(count) / BigInt(line.item.quantity)))
        return [{ id: line.item.id, basis, cap }]
      })
      const currentValue = sum(weights.map(entry => entry.basis))
      const targetValue = multiply(money.toMinor(benefit.setPrice), sets)
      const totalDiscount = Math.max(0, currentValue - targetValue)
      if (!totalDiscount) return
      const allocations = allocateCents(
        Math.min(totalDiscount, sum(weights.map(entry => entry.cap))),
        weights.map(entry => ({ id: entry.id, weight: entry.cap }))
      )
      for (const [id, value] of allocations) context.request(id, value)
      return
    }
    context.applyReduction(benefit.discount, chosen)
  },

  GROUP_PRICE(benefit, context) {
    const { eligible, selected, money, promotion } = context
    const available = eligible.map(line => ({ ...line, item: { ...line.item, quantity: selected.get(line.item.id) ?? 0 } }))
      .filter(line => line.item.quantity > 0)
    const totalUnits = sum(available.map(line => line.item.quantity))
    const groups = Math.min(Math.floor(totalUnits / benefit.groupSize), benefit.maxGroups ?? Infinity)
    if (groups <= 0) return
    const chosen = selectUnits(available, groups * benefit.groupSize, benefit.selection)
    const weights = eligible.flatMap(line => {
      const count = chosen.get(line.item.id) ?? 0
      if (!count) return []
      const basis = promotion.percentageBasis === 'ORIGINAL' ? multiply(line.unit, count)
        : Number(BigInt(line.remaining) * BigInt(count) / BigInt(line.item.quantity))
      const cap = Math.min(line.capacity, Number(BigInt(line.remaining) * BigInt(count) / BigInt(line.item.quantity)))
      return [{ id: line.item.id, basis, cap }]
    })
    const currentValue = sum(weights.map(entry => entry.basis))
    const targetValue = multiply(money.toMinor(benefit.groupPrice), groups)
    const totalDiscount = Math.max(0, currentValue - targetValue)
    if (!totalDiscount) return
    for (const [id, value] of allocateCents(
      Math.min(totalDiscount, sum(weights.map(entry => entry.cap))),
      weights.map(entry => ({ id: entry.id, weight: entry.cap }))
    )) context.request(id, value)
  },

  TIERS(benefit, context) {
    const { eligible, selected, money, promotion } = context
    const targetMetric = benefit.metric === 'QUANTITY' ? sum([...selected.values()])
      : sum(eligible.map(line => multiply(line.unit, selected.get(line.item.id) ?? 0)))
    const tierFor = (metric: number) => [...benefit.tiers].sort((a, b) => b.minimum - a.minimum)
      .find(value => metric >= (benefit.metric === 'VALUE' ? money.toMinor(value.minimum) : value.minimum))
    if (benefit.aggregation === 'TARGET') {
      const tier = tierFor(targetMetric)
      if (tier) context.applyReduction(tier.discount, selected)
      return
    }
    for (const line of eligible) {
      const count = selected.get(line.item.id) ?? 0
      const metric = benefit.metric === 'QUANTITY' ? count : multiply(line.unit, count)
      const tier = tierFor(metric)
      if (tier && count) context.setRequest(line, reduction(tier.discount, line, count, promotion.percentageBasis === 'ORIGINAL', money))
    }
  }
}

/** Builds the request sink and reduction helper shared by every handler for one promotion. */
export function benefitContext(
  base: Omit<BenefitContext, 'setRequest' | 'request' | 'applyReduction'>
): { context: BenefitContext; requests: Map<string, number> } {
  const requests = new Map<string, number>()
  const { eligible, promotion, money } = base
  const setRequest = (line: WorkLine, value: number) => { requests.set(line.item.id, Math.min(value, line.remaining, line.capacity)) }
  const context: BenefitContext = {
    ...base,
    setRequest,
    request: (lineId, value) => { requests.set(lineId, value) },
    applyReduction(value, selected) {
      if (value.type === 'PERCENT') {
        const weights = eligible.map(line => {
          const count = selected.get(line.item.id) ?? 0
          const basis = promotion.percentageBasis === 'ORIGINAL' ? multiply(line.unit, count)
            : Number(BigInt(line.remaining) * BigInt(count) / BigInt(line.item.quantity))
          return { id: line.item.id, weight: basis }
        })
        const desired = allocateCents(percent(sum(weights.map(line => line.weight)), value.value), weights)
        // Earlier promotions may have consumed part of a line. Clamp each share to what the
        // line can still absorb, then move any shortfall to selected lines with room left so
        // the promised percentage is not silently lost.
        const granted = new Map<string, number>()
        const room: { id: string; weight: number }[] = []
        let shortfall = 0
        for (const line of eligible) {
          if (!selected.get(line.item.id)) continue
          const cap = Math.max(0, Math.min(line.remaining, line.capacity))
          const share = Math.min(desired.get(line.item.id) ?? 0, cap)
          granted.set(line.item.id, share)
          shortfall += (desired.get(line.item.id) ?? 0) - share
          room.push({ id: line.item.id, weight: cap - share })
        }
        if (shortfall) {
          const extra = allocateCents(Math.min(shortfall, sum(room.map(line => line.weight))), room)
          for (const [id, value] of extra) granted.set(id, (granted.get(id) ?? 0) + value)
        }
        for (const line of eligible) {
          if (granted.has(line.item.id)) setRequest(line, granted.get(line.item.id)!)
        }
        return
      }
      for (const line of eligible) {
        const count = selected.get(line.item.id) ?? 0
        if (count) setRequest(line, reduction(value, line, count, promotion.percentageBasis === 'ORIGINAL', money))
      }
    }
  }
  return { context, requests }
}

export function applyCartBenefit(benefit: Benefit, context: BenefitContext): void {
  if (benefit.type === 'SHIPPING_FREE') throw new AppError('PROMOTION_ENGINE_UNSUPPORTED_BENEFIT', `Unsupported Promotion Engine cart benefit: ${benefit.type}`, { details: { benefitType: benefit.type } })
  const handler = cartBenefitHandlers[benefit.type] as Handler<CartBenefitType> | undefined
  if (!handler) throw new AppError('PROMOTION_ENGINE_UNSUPPORTED_BENEFIT', `Unsupported Promotion Engine cart benefit: ${(benefit as { type: string }).type}`, { details: { benefitType: (benefit as { type: string }).type } })
  handler(benefit as never, context)
}
