import { emptyPresentation, presentationRequestSchema, promotionPresentationSchema, presentationSettingsSchema } from '../src/types/presentation'
import { resolvePromotionPresentation } from '../src/runtime/promotion-presentation'
import { rule } from './fixtures'

const source = rule({
  valid_from: '2026-03-08T05:00:00Z', valid_to: '2026-03-09T03:59:59Z'
})
const settings = presentationSettingsSchema.parse({
  timeZone: 'America/New_York',
  storeViews: { fr: { fallbackTerms: 'Valide {start date} au {end date}; {start date}.' } }
})
const presentation = promotionPresentationSchema.parse({
  promotionId: source.id, canBeDisplayed: true,
  default: { label: 'Default label', terms: 'Default terms' },
  storeViews: { fr: { label: 'French label' } }
})

test('labels and terms fall back independently without changing the pricing source', () => {
  const before = JSON.stringify(source)
  expect(resolvePromotionPresentation(source, presentation, settings, 'fr')).toMatchObject({
    name: source.description, label: 'French label', labelSource: 'STORE_VIEW',
    terms: 'Default terms', termsSource: 'DEFAULT', hasTerms: true, canBeDisplayed: true
  })
  expect(resolvePromotionPresentation(source, {
    ...presentation, storeViews: { fr: { terms: 'French terms' } }
  }, settings, 'fr')).toMatchObject({
    label: 'Default label', labelSource: 'DEFAULT', terms: 'French terms', termsSource: 'STORE_VIEW'
  })
  expect(resolvePromotionPresentation(source, undefined, null, 'fr')).toMatchObject({
    label: source.description, labelSource: 'NAME', terms: null, termsSource: null, hasTerms: false,
    canBeDisplayed: false
  })
  expect(JSON.stringify(source)).toBe(before)
})

test('fallback terms replace every token using local calendar dates across DST', () => {
  expect(resolvePromotionPresentation({ ...source, valid_from: '2026-03-08', valid_to: '2026-03-09' }, undefined, settings, 'fr').terms)
    .toBe('Valide 2026-03-08 au 2026-03-09; 2026-03-08.')
  expect(resolvePromotionPresentation(source, undefined, settings, 'fr')).toMatchObject({
    terms: 'Valide 2026-03-08 au 2026-03-08; 2026-03-08.', termsSource: 'FALLBACK', hasTerms: true
  })
  for (const [value, kind] of [
    [source, 'CATALOG'],
    [{ ...source, valid_to: null }, 'CART'],
    [{ ...source, valid_from: null }, 'CART']
  ] as const) {
    expect(resolvePromotionPresentation(value, undefined, settings, 'fr', kind).hasTerms).toBe(false)
  }
  expect(resolvePromotionPresentation(source, undefined, settings, 'en').terms).toBeNull()
  expect(resolvePromotionPresentation(source, { ...presentation, canBeDisplayed: false }, settings, 'fr', 'CATALOG'))
    .toMatchObject({ canBeDisplayed: true })
})

test('terms preserve long text, markup and line breaks verbatim, and coupons cannot advertise', () => {
  const terms = `<b>As typed</b>\n${'Long terms. '.repeat(200)}`
  const metadata = promotionPresentationSchema.parse({
    ...presentation, storeViews: { fr: { terms } }
  })
  expect(resolvePromotionPresentation({ ...source, requires_redemption: true }, metadata, settings, 'fr'))
    .toMatchObject({ terms, termsSource: 'STORE_VIEW', canBeDisplayed: false })
})

test('metadata contracts reject invalid zones, duplicate IDs, blank translations and unsafe view keys', () => {
  expect(() => presentationSettingsSchema.parse({ ...settings, timeZone: 'Not/A_Timezone' })).toThrow()
  for (const text of [{ label: ' ' }, { terms: ' \n' }]) {
    expect(() => promotionPresentationSchema.parse({ ...presentation, default: text })).toThrow()
  }
  expect(() => promotionPresentationSchema.parse({ ...presentation, storeViews: { constructor: {} } })).toThrow()
  expect(() => presentationRequestSchema.parse({
    operation: 'savePromotionPresentation', version: 0, settings, promotions: [presentation, presentation]
  })).toThrow('only one')
  expect(() => presentationRequestSchema.parse({
    operation: 'promotionPresentation', storeId: 2
  })).toThrow()
  expect(emptyPresentation(1)).toMatchObject({ version: 0, revision: null, settings: null, promotions: [] })
})
