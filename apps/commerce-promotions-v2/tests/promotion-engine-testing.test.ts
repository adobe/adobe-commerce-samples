import {
  inspectPromotionOrder, newPromotionProfile, previewPromotionEngine,
  readPromotionProfile, savePromotionTestProfile, editPromotionWebsite, withExcludedSkus, type EnginePreviewRequest
} from '../web-src/src/promotion-engine-testing'
import { allowStorefrontOrigin } from '../src/runtime/storefront'

const settings = {
  endpoint: 'https://fixture.invalid/api/v1/web/promotions/promotions-admin',
  apiKey: 'fixture-key', token: 'fixture-ims-token', orgId: 'fixture-org'
}
const profile = newPromotionProfile(1, 'USD')
const state = { storeId: 1, version: 7, revision: null, profile }
let fetchMock: jest.SpiedFunction<typeof fetch>
beforeEach(() => {
  fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify(state), { status: 200 }))
})
afterEach(() => jest.restoreAllMocks())

test('live activation requires explicit confirmation before any request', async () => {
  await expect(savePromotionTestProfile(settings, state, profile, true)).rejects.toThrow('Confirm live activation')
  expect(fetchMock).not.toHaveBeenCalled()
})

test('disabled saves preserve the exact workspace CAS version and do not mutate the source profile', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ ...state, version: 8 }), { status: 200 }))
  const enabled = { ...profile, enabled: true }
  await savePromotionTestProfile(settings, state, enabled, false)
  const request = fetchMock.mock.calls[0]![1]!
  expect(JSON.parse(String(request.body))).toEqual({
    operation: 'savePromotionProfile', version: 7, profile
  })
  expect(enabled.enabled).toBe(true)
})

test('confirmed activation uses current host credentials, not a stale token', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ ...state, profile: { ...profile, enabled: true } }), { status: 200 }))
  await savePromotionTestProfile({ ...settings, getCredentials: () => ({ token: 'current-token', orgId: 'current-org' }) },
    state, profile, true, true)
  const request = fetchMock.mock.calls[0]![1]!
  const headers = new Headers(request.headers)
  expect(headers.get('Authorization')).toBe('Bearer current-token')
  expect(headers.get('x-gw-ims-org-id')).toBe('current-org')
  expect(JSON.parse(String(request.body)).profile.enabled).toBe(true)
})

test('concurrency and backend activation refusals surface instead of reporting success', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'Workspace changed. Reload before retrying.' }), { status: 409 }))
  await expect(savePromotionTestProfile(settings, state, profile, false)).rejects.toThrow('Workspace changed')
})

test('preview rejects malformed input locally and rejects responses claiming native mutation', async () => {
  const input: EnginePreviewRequest = { operation: 'evaluatePromotions', authorizedPromotionIds: [], items: [{ id: 'line', sku: 'A', quantity: 0 }] }
  await expect(previewPromotionEngine(settings, input)).rejects.toThrow()
  await expect(previewPromotionEngine(settings, { ...input, items: [{ id: 'line', sku: 'A', quantity: 1.5 }] })).rejects.toThrow()
  expect(fetchMock).not.toHaveBeenCalled()
  fetchMock.mockResolvedValue(new Response(JSON.stringify({
    version: 1, mode: 'PREVIEW', currency: 'USD', moneyUnit: 'MINOR_UNITS', minorUnitDigits: 2, reservesCoupons: false, updatesNativeCart: true,
    subtotal: 100, cartDiscount: 0, discount: 0, total: 100,
    lines: [], applied: [], decisions: [], shippingMethods: []
  }), { status: 200 }))
  await expect(previewPromotionEngine(settings, { ...input, items: [{ id: 'line', sku: 'A', quantity: 1 }] })).rejects.toThrow()
})

test('clearing excluded SKUs removes the exclusion but preserves other selector filters', () => {
  expect(withExcludedSkus({ skus: ['A'] }, [])).toBeUndefined()
  expect(withExcludedSkus({ skus: ['A'], categoryIds: ['4'] }, [])).toEqual({ categoryIds: ['4'] })
})

test('website renaming survives clearing the field and keeps promotion references consistent', () => {
  const source = { ...profile, promotions: [{
    id: 'campaign', description: 'Campaign', status: 'DRAFT' as const, requires_redemption: false,
    valid_from: null, valid_to: null, priority: 1, scope: 'CART' as const, benefit: { type: 'PERCENT' as const, value: 10 },
    stop: false, percentageBasis: 'COMPOUND' as const, websiteIds: [profile.websiteId],
    conditions: { minimumSubtotalByWebsite: { [profile.websiteId]: 100 } }
  }] }
  const cleared = editPromotionWebsite(source, { id: '' })
  const renamed = editPromotionWebsite(cleared, { id: 'renamed' })
  expect(renamed.websiteId).toBe('renamed')
  expect(renamed.websites[0]?.id).toBe('renamed')
  expect(renamed.promotions[0]).toMatchObject({
    websiteIds: ['renamed'], conditions: { minimumSubtotalByWebsite: { renamed: 100 } }
  })
})

test('order inspection validates numeric entity IDs and profile loading validates the response', async () => {
  await expect(inspectPromotionOrder(settings, '0000123')).rejects.toThrow('positive numeric order ID')
  expect(fetchMock).not.toHaveBeenCalled()
  await expect(readPromotionProfile(settings)).resolves.toEqual(state)
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ ...state, profile: { enabled: true } }), { status: 200 }))
  await expect(readPromotionProfile(settings)).rejects.toThrow()
})

test('only the exact configured HTTPS management origin is added to public lookups', () => {
  const params = { STOREFRONT_REPOSITORY: 'owner/store', MANAGEMENT_UI_ORIGIN: 'https://merchant.example' }
  expect(() => allowStorefrontOrigin({ ...params, __ow_headers: { origin: 'https://merchant.example' } })).not.toThrow()
  expect(() => allowStorefrontOrigin({ ...params, __ow_headers: { origin: 'https://main--store--owner.aem.page' } })).not.toThrow()
  for (const origin of ['https://merchant.example.evil', 'http://merchant.example', 'https://merchant.example/path', 'https://attacker.example']) {
    expect(() => allowStorefrontOrigin({ ...params, __ow_headers: { origin } })).toThrow()
  }
  expect(() => allowStorefrontOrigin({
    MANAGEMENT_UI_ORIGIN: 'http://merchant.example', __ow_headers: { origin: 'http://merchant.example' }, STOREFRONT_REPOSITORY: 'owner/store'
  })).toThrow()
})
