import { ruleSchema } from '../src/types/rules'
import { pricingOfferSchema } from '../src/types/offers'
import { addApproverEmail, approvalRequestFromDraft, promotionDraft, promotionFromDraft, promotionStateChange, promotionDateTime, validatePromotionStep, campaignPolicy, campaignWithPolicy } from '../web-src/src/promotion-form'
import { isRuleActive } from '../src/engine/staging-evaluator'
import { lifecycle, localDateTime } from '../web-src/src/management'

const source = () => ruleSchema.parse({
  id: 'campaign', description: 'Existing offer', status: 'ACTIVE', kind: 'FIXED', value: 10,
  valid_from: '2025-01-01T12:34:56.789Z', valid_to: '2099-01-01T12:34:56.789Z',
  priority: -3, scope: 'ITEM', stacking_mode: 'COMPOUND', exclusive_group: 'seasonal',
  stop_further_processing: true, stop_scope_processing: true,
  skus: ['A'], category_ids: ['42'], customer_groups: ['1'], customer_ids: ['7'], minimum_subtotal: 25
})

test('adding an approver accepts exactly one valid address and normalizes duplicates', () => {
  expect(addApproverEmail(['first@example.com'], ' second@example.com '))
    .toEqual(['first@example.com', 'second@example.com'])
  expect(addApproverEmail(['first@example.com'], ' FIRST@example.com '))
    .toEqual(['first@example.com'])
  for (const input of ['invalid', 'first@example.com,second@example.com', 'first@example.com;second@example.com', 'first@example.com second@example.com']) {
    expect(() => addApproverEmail([], input)).toThrow('valid approver email')
  }
})

test('saving requests the added approvers only when approval is required', () => {
  expect(approvalRequestFromDraft({ required: true, emails: ['first@example.com'] })).toEqual(['first@example.com'])
  expect(approvalRequestFromDraft({ required: false, emails: ['first@example.com'] })).toBeUndefined()
  expect(() => approvalRequestFromDraft({ required: true, emails: [] })).toThrow('Add at least one approver')
})

test('unchanged editing preserves mixed targeting, timestamps and advanced behavior exactly', () => {
  const rule = source()
  const draft = promotionDraft(rule)
  expect(draft.productMode).toBe('combined')
  expect(draft.audienceMode).toBe('combined')
  expect(promotionFromDraft(draft, rule.id, rule)).toEqual(rule)
})
test('enabling a start later in the same minute overrides preserved seconds', () => {
  const now = Date.parse('2030-01-01T10:15:10Z')
  const rule = { ...source(), valid_from: '2030-01-01T10:15:50Z' }
  const draft = promotionDraft(rule)
  const result = promotionFromDraft({
    ...draft, ...promotionStateChange('ACTIVE', draft.starts, now, rule.valid_from)
  }, rule.id, rule)
  expect(Date.parse(result.valid_from)).toBe(now)
})
test('unchanged schedule labels use the original instant in a repeated local hour', () => {
  const from = '2026-11-01T06:15:00Z'
  expect(lifecycle({
    status: 'ACTIVE', valid_from: promotionDateTime(localDateTime(from), from), valid_to: '2099-01-01T00:00:00Z'
  }, Date.parse('2026-11-01T05:30:00Z'))).toBe('Scheduled')
})
test.each(['SCHEDULED', 'ACTIVE'] as const)('enabling a future %s promotion starts it now without changing its end or other terms', status => {
  const now = Date.parse('2030-01-01T10:15:30Z')
  const rule = { ...source(), status, valid_from: '2030-01-02T10:15:30Z' }
  const draft = promotionDraft(rule)
  expect(isRuleActive(rule, now)).toBe(false)
  const result = promotionFromDraft({ ...draft, ...promotionStateChange('ACTIVE', draft.starts, now) }, rule.id, rule)
  expect(result).toEqual({ ...rule, status: 'ACTIVE', valid_from: result.valid_from })
  expect(now - Date.parse(result.valid_from)).toBeGreaterThanOrEqual(0)
  expect(now - Date.parse(result.valid_from)).toBeLessThan(60000)
  expect(isRuleActive(result, now)).toBe(true)
})
test('editing a future enabled promotion without explicitly enabling it preserves its schedule', () => {
  const now = Date.parse('2030-01-01T10:15:30Z')
  const rule = { ...source(), valid_from: '2030-01-02T10:15:30Z' }
  const result = promotionFromDraft(promotionDraft(rule), rule.id, rule)
  expect(result).toEqual(rule)
  expect(isRuleActive(result, now)).toBe(false)
})
test('new promotions start as inactive drafts without product or audience selectors', () => {
  const draft = promotionDraft(undefined, 'PERCENT', Date.parse('2030-01-01T00:00:00Z'))
  draft.name = 'New offer'
  expect(promotionFromDraft(draft, 'new')).toMatchObject({
    status: 'DRAFT', scope: 'CART', priority: 10, skus: [], category_ids: [], customer_groups: [], customer_ids: []
  })
})
test.each(['all', 'products', 'categories'] as const)('changing product mode to %s explicitly replaces the old combination', mode => {
  const rule = source()
  const draft = { ...promotionDraft(rule), productMode: mode }
  const result = promotionFromDraft(draft, rule.id, rule)
  expect(result.skus).toEqual(mode === 'products' ? ['A'] : [])
  expect(result.category_ids).toEqual(mode === 'categories' ? ['42'] : [])
  expect(result.customer_groups).toEqual(['1'])
  expect(result.customer_ids).toEqual(['7'])
})
test.each(['all', 'groups', 'customers'] as const)('changing audience mode to %s preserves only the chosen audience', mode => {
  const rule = source()
  const result = promotionFromDraft({ ...promotionDraft(rule), audienceMode: mode }, rule.id, rule)
  expect(result.customer_groups).toEqual(mode === 'groups' ? ['1'] : [])
  expect(result.customer_ids).toEqual(mode === 'customers' ? ['7'] : [])
  expect(result.skus).toEqual(['A'])
  expect(result.category_ids).toEqual(['42'])
})
test('turning off minimum spend removes the requirement without altering other campaign terms', () => {
  const rule = source()
  expect(promotionFromDraft({ ...promotionDraft(rule), minimumEnabled: false }, rule.id, rule).minimum_subtotal).toBe(0)
})
test.each(['products', 'categories'] as const)('empty %s targeting prevents advancing eligibility', productMode => {
  const draft = { ...promotionDraft(), productMode }
  expect(() => validatePromotionStep(draft, 1)).toThrow('at least one')
})
test.each(['groups', 'customers'] as const)('empty %s audience prevents advancing eligibility', audienceMode => {
  expect(() => validatePromotionStep({ ...promotionDraft(), audienceMode }, 1)).toThrow('at least one')
})
test.each(['', ' ', 'NaN', '-1', 'Infinity', '101'])('invalid percentage %j cannot advance the offer step', value => {
  expect(() => validatePromotionStep({ ...promotionDraft(), name: 'Offer', value }, 0)).toThrow()
})
test('invalid dates and reversed windows cannot advance the schedule step', () => {
  const draft = promotionDraft(source())
  expect(() => validatePromotionStep({ ...draft, starts: '' }, 2)).toThrow('valid')
  expect(() => validatePromotionStep({ ...draft, ends: draft.starts }, 2)).toThrow('after')
})
test('behavior settings change only advanced fields, not the offer, targets or dates', () => {
  const rule = source()
  expect(campaignWithPolicy(rule, { ...campaignPolicy(rule), priority: '22', scope: 'CART' }))
    .toEqual({ ...rule, priority: 22, scope: 'CART' })
})
test('store-default stacking and an empty exclusive group remove overrides rather than serializing undefined', () => {
  const rule = source()
  const result = campaignWithPolicy(rule, { ...campaignPolicy(rule), stacking: '', exclusiveGroup: '' })
  expect(result).not.toHaveProperty('stacking_mode')
  expect(result).not.toHaveProperty('exclusive_group')
})
test('pricing-offer behavior preserves BOGO terms, targeting and schedule', () => {
  const offer = pricingOfferSchema.parse({
    type: 'BOGO', id: 'bogo', description: 'Buy one get one', buy: 1, free: 1, priority: 10,
    status: 'ACTIVE', skus: ['A'], valid_from: '2025-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z'
  })
  expect(campaignWithPolicy(offer, { ...campaignPolicy(offer), priority: '5' })).toEqual({ ...offer, priority: 5 })
})
test.each(['', ' ', '1.5', 'Infinity'])('invalid priority %j is rejected explicitly', priority => {
  const rule = source()
  expect(() => campaignWithPolicy(rule, { ...campaignPolicy(rule), priority })).toThrow('whole-number')
})

test('every-$X and capped promotions round-trip through the editor, and the cap is dropped for kinds without one', () => {
  const draft = { ...promotionDraft(undefined, 'STEP'), name: 'Every 100', value: '10', step: '100', capEnabled: true, cap: '40' }
  const saved = promotionFromDraft(draft, 'step')
  expect(saved).toMatchObject({ kind: 'STEP', value: 10, step_amount: 100, maximum_discount: 40 })
  expect(promotionFromDraft(promotionDraft(saved), 'step', saved)).toEqual(saved)
  const fixed = promotionFromDraft({ ...promotionDraft(saved), kind: 'FIXED' }, 'step', saved)
  expect(fixed.step_amount).toBeUndefined()
  expect(fixed.maximum_discount).toBeUndefined()
  expect(() => validatePromotionStep({ ...draft, step: '0' }, 0)).toThrow('positive spend step')
  expect(() => validatePromotionStep({ ...draft, cap: '' }, 0)).toThrow('positive maximum discount')
})
