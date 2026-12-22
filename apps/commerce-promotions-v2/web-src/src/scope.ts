import { promotionStoreViews, homeWebsiteId, scopeLabel, type Scoped, type StoreView } from '../../src/types/scope'

/** Store views a draft's scope selects. */
export function selectedViews(scope: Scoped, stores: readonly StoreView[], homeStoreViewId: number): number[] {
  return promotionStoreViews(scope, stores, homeWebsiteId(stores, homeStoreViewId)).map(view => view.id)
}

/**
 * The scope fields for a set of selected store views: whole websites when every view of each chosen
 * website is selected, otherwise the chosen websites narrowed to the selected views.
 */
export function scopeFromViews(selected: readonly number[], stores: readonly StoreView[], websiteOnly = false): Scoped {
  const chosen = new Set(selected)
  const websites = [...new Set(stores.filter(view => chosen.has(view.id)).map(view => view.websiteId))].sort((a, b) => a - b)
  const whole = websites.every(id => stores.filter(view => view.websiteId === id).every(view => chosen.has(view.id)))
  return {
    website_ids: websites.map(String),
    ...whole || websiteOnly ? {} : { store_view_ids: stores.filter(view => chosen.has(view.id)).map(view => String(view.id)) }
  }
}

/** Scope fields to save: absent when the store map is unknown, so existing promotions are unchanged. */
export function scopeFields(selected: readonly number[], stores: readonly StoreView[], websiteOnly = false): Scoped {
  return stores.length ? scopeFromViews(selected, stores, websiteOnly) : {}
}

export function validateScope(selected: readonly number[], stores: readonly StoreView[], currency: string): void {
  if (!stores.length) return
  if (!selected.length) throw new Error('Choose at least one website or store view.')
  const foreign = stores.find(view => selected.includes(view.id) && view.currency !== currency)
  if (foreign) throw new Error(`${foreign.websiteName} uses ${foreign.currency}; promotion amounts are in ${currency}.`)
}

export const group = <T,>(items: readonly T[], key: (item: T) => number) => {
  const groups = new Map<number, T[]>()
  for (const item of items) groups.set(key(item), [...groups.get(key(item)) ?? [], item])
  return [...groups.values()]
}

export type ScopeFilter = string
/** Options for the admin scope filter: everything, then each website, store and store view. */
export function scopeFilterOptions(stores: readonly StoreView[]): { value: ScopeFilter; label: string }[] {
  const options = [{ value: 'all', label: 'All websites' }]
  for (const website of group(stores, view => view.websiteId)) {
    options.push({ value: `w:${website[0]!.websiteId}`, label: website[0]!.websiteName })
    for (const store of group(website, view => view.storeId)) {
      options.push({ value: `s:${store[0]!.storeId}`, label: `${website[0]!.websiteName} › ${store[0]!.storeName}` })
      for (const view of store) options.push({ value: `v:${view.id}`, label: `${website[0]!.websiteName} › ${store[0]!.storeName} › ${view.name}` })
    }
  }
  return options
}

/** Whether a promotion applies anywhere in the filtered scope. */
export function inScopeFilter(promotion: Scoped, filter: ScopeFilter, stores: readonly StoreView[], homeStoreViewId: number): boolean {
  if (filter === 'all' || !stores.length) return true
  const [level, raw] = filter.split(':')
  const id = Number(raw)
  const views = selectedViews(promotion, stores, homeStoreViewId)
  return stores.some(view => views.includes(view.id)
    && (level === 'w' ? view.websiteId === id : level === 's' ? view.storeId === id : view.id === id))
}

export const promotionScopeLabel = (promotion: Scoped, stores: readonly StoreView[], homeStoreViewId: number) =>
  scopeLabel(promotion, stores, homeWebsiteId(stores, homeStoreViewId))
