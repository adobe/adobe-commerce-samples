import type { PresentationSettings, PromotionPresentation } from '../types/presentation'
import { valueFor } from '../utils'

interface PromotionTextSource {
  description: string
  valid_from?: string | null
  valid_to?: string | null
  requires_redemption?: boolean
}

function localDate(value: string, timeZone: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const parts = new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(value))
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function resolvePromotionPresentation(
  source: PromotionTextSource, presentation: PromotionPresentation | undefined,
  settings: PresentationSettings | null, storeView: string, kind: 'CART' | 'CATALOG' = 'CART'
) {
  const localized = valueFor(presentation?.storeViews, storeView)
  const configured = valueFor(settings?.storeViews, storeView)
  const label = localized?.label ?? presentation?.default.label ?? source.description
  let terms = localized?.terms ?? presentation?.default.terms ?? null
  let termsSource: 'STORE_VIEW' | 'DEFAULT' | 'FALLBACK' | null =
    localized?.terms !== undefined ? 'STORE_VIEW' : presentation?.default.terms !== undefined ? 'DEFAULT' : null
  if (terms === null && kind === 'CART' && source.valid_from && source.valid_to && configured?.fallbackTerms && settings) {
    terms = configured.fallbackTerms
      .replaceAll('{start date}', localDate(source.valid_from, settings.timeZone))
      .replaceAll('{end date}', localDate(source.valid_to, settings.timeZone))
    termsSource = 'FALLBACK'
  }
  return {
    name: source.description, label,
    labelSource: localized?.label !== undefined ? 'STORE_VIEW' : presentation?.default.label !== undefined ? 'DEFAULT' : 'NAME',
    terms, termsSource, hasTerms: terms !== null,
    canBeDisplayed: !source.requires_redemption && (kind === 'CATALOG' || (presentation?.canBeDisplayed ?? false))
  }
}
