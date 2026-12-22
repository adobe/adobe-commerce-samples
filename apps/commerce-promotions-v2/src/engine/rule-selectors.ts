import type { Rule } from '../types/rules'

export interface RuleSelectors {
  readonly targeted: boolean
  readonly skus: ReadonlySet<string>
  readonly categories: ReadonlySet<string>
  readonly customerGroups: ReadonlySet<string>
  readonly customerIds: ReadonlySet<string>
  readonly restrictedCustomers: boolean
}

// Published rules are frozen and long-lived, so selectors are compiled once per
// rule object instead of scanning arrays of up to 10,000 values per cart line.
const cache = new WeakMap<Rule, RuleSelectors>()

export function ruleSelectors(rule: Rule): RuleSelectors {
  let selectors = cache.get(rule)
  if (!selectors) {
    selectors = {
      targeted: rule.skus.length > 0 || rule.category_ids.length > 0,
      skus: new Set(rule.skus),
      categories: new Set(rule.category_ids),
      customerGroups: new Set(rule.customer_groups),
      customerIds: new Set(rule.customer_ids),
      restrictedCustomers: rule.customer_groups.length > 0 || rule.customer_ids.length > 0
    }
    // Only immutable (published) rules can be cached safely.
    if (Object.isFrozen(rule)) cache.set(rule, selectors)
  }
  return selectors
}

export function matchesCustomer(selectors: RuleSelectors, customerGroup?: string, customerId?: string): boolean {
  if (!selectors.restrictedCustomers) return true
  return selectors.customerGroups.has(customerGroup ?? '') || selectors.customerIds.has(customerId ?? '')
}

export function matchesLine(selectors: RuleSelectors, sku: string, categoryIds?: readonly string[]): boolean {
  return !selectors.targeted || selectors.skus.has(sku) || !!categoryIds?.some(id => selectors.categories.has(id))
}
