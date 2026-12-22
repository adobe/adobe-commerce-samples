import { isRuleActive } from '../src/engine/staging-evaluator'
import { evaluationTime, AuthenticationError } from '../src/runtime/auth'
import { rule, now, publicKey, previewToken } from './fixtures'

const campaign = rule({ valid_from: '2030-01-15T12:00:00Z', valid_to: '2030-01-16T12:00:00Z' })
test('start inclusive, end exclusive', () => {
  expect(isRuleActive(campaign, now - 1)).toBe(false)
  expect(isRuleActive(campaign, now)).toBe(true)
  expect(isRuleActive(campaign, now + 86400000 - 1)).toBe(true)
  expect(isRuleActive(campaign, now + 86400000)).toBe(false)
})
test.each(['DRAFT', 'EXPIRED', 'ARCHIVED'] as const)('%s never runs, including preview', status => {
  expect(isRuleActive({ ...campaign, status }, now)).toBe(false)
})
test('scheduled rule activates without a scheduler write', () => {
  expect(isRuleActive({ ...campaign, status: 'SCHEDULED' }, now)).toBe(true)
})

const params = (claims: Record<string, unknown> = {}, algorithm = 'RS256') => ({
  PREVIEW_PUBLIC_KEY: publicKey, PREVIEW_ISSUER: 'trusted-admin', PREVIEW_AUDIENCE: 'commerce-promotions-preview',
  __ow_headers: {
    'x-promotions-preview-time': '2031-02-01T00:00:00Z',
    'x-promotions-preview-authorization': `Bearer ${previewToken(claims, algorithm)}`
  }
})
test('verified admin capability authorizes future time', () => {
  expect(evaluationTime(params(), 1, now)).toBe(Date.parse('2031-02-01T00:00:00Z'))
})
test('no preview header uses current time', () => {
  expect(evaluationTime({}, 1, now)).toBe(now)
})
test('a session token merely being present does not authorize preview', () => {
  expect(() => evaluationTime({ __ow_headers: { 'x-promotions-preview-time': '2031-01-01T00:00:00Z', authorization: 'Bearer arbitrary' } }, 1, now)).toThrow(AuthenticationError)
})
test.each([
  { exp: now / 1000 }, { iat: now / 1000 + 1 }, { aud: 'other' }, { iss: 'other' },
  { store_id: 2 }, { permissions: [] }, { exp: now / 1000 + 301 }
])('rejects incorrect JWT claims %j', claims => {
  expect(() => evaluationTime(params(claims), 1, now)).toThrow(AuthenticationError)
})
test('algorithm confusion is rejected', () => {
  expect(() => evaluationTime(params({}, 'HS256'), 1, now)).toThrow(AuthenticationError)
})
