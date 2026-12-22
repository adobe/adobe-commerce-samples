import type { Rule } from '../types/rules'
import type { MoneyUnits } from './money'

export function milestoneDiscount(rule: Rule, subtotalMinor: number, money: MoneyUnits): number {
  let discount = 0
  let highestThreshold = -1
  for (const step of rule.milestones) {
    const threshold = money.toMinor(step.threshold)
    if (threshold <= subtotalMinor && threshold > highestThreshold) {
      highestThreshold = threshold
      discount = money.toMinor(step.discount)
    }
  }
  return discount
}

/** Every-$X promotions: `value` off for each whole `step_amount` in the eligible spend. */
export function stepDiscount(rule: Rule, basisMinor: number, money: MoneyUnits): number {
  const step = money.toMinor(rule.step_amount ?? 0)
  return step > 0 ? Math.floor(basisMinor / step) * money.toMinor(rule.value) : 0
}
