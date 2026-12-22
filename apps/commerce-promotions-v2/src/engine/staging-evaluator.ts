import type { Rule } from '../types/rules'

type Scheduled = Pick<Rule, 'status' | 'valid_from' | 'valid_to'>
const windows = new WeakMap<Scheduled, readonly [number, number]>()

export function isRuleActive(rule: Scheduled, time: number): boolean {
  if (rule.status !== 'ACTIVE' && rule.status !== 'SCHEDULED') return false
  let window = windows.get(rule)
  if (!window) {
    window = [Date.parse(rule.valid_from), Date.parse(rule.valid_to)]
    // Only immutable (published) definitions can be cached safely.
    if (Object.isFrozen(rule)) windows.set(rule, window)
  }
  return time >= window[0] && time < window[1]
}
