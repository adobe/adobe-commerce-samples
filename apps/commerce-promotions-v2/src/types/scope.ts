import * as z from 'zod'

const numericId = z.string().regex(/^\d+$/)
const positiveId = z.number().int().positive()
const code = z.string().min(1).max(255)

/** A Commerce store view with its store (group), website and base currency. */
export const storeViewSchema = z.object({
  id: positiveId, code, name: z.string().max(255),
  storeId: positiveId, storeCode: code, storeName: z.string().max(255),
  websiteId: positiveId, websiteCode: code, websiteName: z.string().max(255),
  currency: z.string().regex(/^[A-Z]{3}$/)
}).strict()
export type StoreView = z.infer<typeof storeViewSchema>
export const storeMapSchema = z.array(storeViewSchema).max(1000)

/**
 * Where a promotion applies. `website_ids` absent means the website of the app's own store view, which is
 * where every promotion applied before scopes existed. `store_view_ids` narrows the websites to those views.
 */
export const scopeFields = {
  website_ids: z.array(numericId).min(1).max(1000).optional(),
  store_view_ids: z.array(numericId).min(1).max(1000).optional()
}
export interface Scoped { website_ids?: readonly string[]; store_view_ids?: readonly string[] }

/** The website a promotion without explicit websites belongs to. */
export function homeWebsiteId(stores: readonly StoreView[], homeStoreViewId: number): number | undefined {
  return stores.find(view => view.id === homeStoreViewId)?.websiteId
}

/** Websites a promotion targets; the app's own website when none were chosen. */
export function promotionWebsites(promotion: Scoped, homeWebsite: number | undefined): string[] {
  return promotion.website_ids ? [...promotion.website_ids] : homeWebsite === undefined ? [] : [String(homeWebsite)]
}

/** Whether a promotion applies in a store view. */
export function appliesIn(promotion: Scoped, view: Pick<StoreView, 'id' | 'websiteId'>, homeWebsite: number | undefined): boolean {
  if (!promotionWebsites(promotion, homeWebsite).includes(String(view.websiteId))) return false
  return !promotion.store_view_ids || promotion.store_view_ids.includes(String(view.id))
}

/** Store views a promotion applies in. */
export function promotionStoreViews(promotion: Scoped, stores: readonly StoreView[], homeWebsite: number | undefined): StoreView[] {
  return stores.filter(view => appliesIn(promotion, view, homeWebsite))
}

/** Validates scope references against the store map; returns a merchant-facing problem or undefined. */
export function scopeProblem(promotion: Scoped & { type?: string }, stores: readonly StoreView[], homeWebsite: number | undefined, currency: string): string | undefined {
  if (!stores.length) return promotion.website_ids || promotion.store_view_ids ? 'Store scopes need the Commerce association.' : undefined
  const websites = promotionWebsites(promotion, homeWebsite)
  const known = new Set(stores.map(view => String(view.websiteId)))
  if (websites.some(id => !known.has(id))) return 'A selected website no longer exists in Commerce.'
  if (promotion.store_view_ids) {
    if (promotion.type === 'FREE_SHIPPING') return 'Free shipping applies to whole websites; Commerce cannot limit it to store views.'
    for (const id of promotion.store_view_ids) {
      const view = stores.find(value => String(value.id) === id)
      if (!view) return 'A selected store view no longer exists in Commerce.'
      if (!websites.includes(String(view.websiteId))) return 'Each selected store view must belong to a selected website.'
    }
  }
  const foreign = stores.filter(view => websites.includes(String(view.websiteId)) && view.currency !== currency)
  if (foreign.length) {
    return `Promotion amounts are in ${currency}; ${foreign[0]!.websiteName} uses ${foreign[0]!.currency}. Choose websites that use ${currency}.`
  }
  return undefined
}

/** Short merchant label for a promotion's scope. */
export function scopeLabel(promotion: Scoped, stores: readonly StoreView[], homeWebsite: number | undefined): string {
  if (!stores.length) return 'This store'
  const websites = promotionWebsites(promotion, homeWebsite)
  const allWebsites = new Set(stores.map(view => view.websiteId)).size
  if (!promotion.store_view_ids) {
    if (websites.length > 1 && websites.length === allWebsites) return 'All websites'
    if (websites.length > 1) return `${websites.length} websites`
    return stores.find(view => String(view.websiteId) === websites[0])?.websiteName ?? `Website ${websites[0]}`
  }
  if (promotion.store_view_ids.length > 1) return `${promotion.store_view_ids.length} store views`
  const view = stores.find(value => String(value.id) === promotion.store_view_ids![0])
  return view ? `${view.storeName} · ${view.name}` : `Store view ${promotion.store_view_ids[0]}`
}
