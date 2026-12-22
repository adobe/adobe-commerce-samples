import { cart, context, now, rule, snapshot, storeMap } from './fixtures'
import type { ManagementDocument } from '../src/db/repositories/management'
import { defaultConfig } from '../src/types/config'
import { promotionProfileSchema } from '../src/promotion-engine/types'
import { promotionBoundary } from '../src/promotion-engine/dates'
import { approvalFingerprint } from '../src/management/approvals'
import { evaluateTotalsDetailed } from '../src/engine/evaluators'

jest.mock('../src/runtime/commerce-data', () => ({ commerceCatalogConnection: jest.fn() }))
const commerce = jest.mocked(require('../src/runtime/commerce-data') as typeof import('../src/runtime/commerce-data'))
const { prepareAutomaticPublication }: typeof import('../src/db/automatic-publication') = require('../src/db/automatic-publication')
const params = { COMMERCE_STORE_ID: '1', AIO_COMMERCE_AUTH_IMS_CLIENT_ID: 'server-client' }
const storefront = {
  graphqlUrl: 'https://test.api.commerce.adobe.com/tenant/graphql', storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main'
}
const workspace = (): ManagementDocument => ({
  _id: 'store:1', version: 1, updatedAt: '', updatedBy: 'test',
  rules: [rule({ skus: ['new-sku'] })], currency: 'USD', config: defaultConfig
})

beforeEach(() => {
  commerce.commerceCatalogConnection.mockResolvedValue({
    baseUrl: 'https://test.api.commerce.adobe.com/tenant/', storeCode: 'default', currency: 'USD',
    websiteCode: 'base', storeGroupCode: 'main', stores: storeMap
  })
})
afterEach(() => jest.clearAllMocks())

test('local publication end boundaries preserve DST days and the maximum supported calendar year', () => {
  expect(new Date(promotionBoundary('2030-03-10', 'America/Los_Angeles', true)).toISOString()).toBe('2030-03-11T07:00:00.000Z')
  expect(new Date(promotionBoundary('9999-12-31', 'UTC', true)).toISOString()).toBe('+010000-01-01T00:00:00.000Z')
})

test('publications hold promotions and the store binding, never product data', async () => {
  const result = await prepareAutomaticPublication(workspace(), params)
  expect(result).not.toHaveProperty('catalog')
  expect(result).not.toHaveProperty('contracts')
  expect(result?.storefront).toEqual(storefront)
  expect(result?.base_currency_code).toBe('USD')
  expect(commerce.commerceCatalogConnection).toHaveBeenCalledTimes(1)
})

test('pending approvals cannot publish enabled rules or executable coupon drafts, and approval state stays private', async () => {
  const coupon = rule({ status: 'DRAFT', requires_redemption: true })
  const approval = {
    approvers: ['approver@example.com'], fingerprint: approvalFingerprint(coupon),
    approved: false
  }
  const document = { ...workspace(), rules: [coupon], approvals: { a: approval }, liveRevision: 'old' }
  const pending = await prepareAutomaticPublication(document, params, { published: snapshot() })
  expect(pending?.rules).toEqual([])
  expect(pending).not.toHaveProperty('approvals')
  await expect(prepareAutomaticPublication({ ...document, rules: [{ ...coupon, status: 'ACTIVE' }] }, params))
    .rejects.toThrow('approval is pending')
  const approved = await prepareAutomaticPublication({
    ...document, approvals: { a: { ...approval, approved: true, approvedBy: 'First Reviewer', approvedAt: '2026-12-02T00:00:00Z' } }
  }, params, { published: snapshot() })
  expect(approved?.rules).toEqual([coupon])
  expect(JSON.stringify(approved)).not.toContain('approver@example.com')
})

test.each([
  ['future', '2030-01-16T00:00:00Z', '2030-01-17T00:00:00Z', false],
  ['started', '2030-01-14T00:00:00Z', '2030-01-16T00:00:00Z', true],
  ['expired', '2030-01-13T00:00:00Z', '2030-01-14T00:00:00Z', false]
] as const)('approval preserves a %s schedule and checkout respects its original window', async (_label, valid_from, valid_to, appliesNow) => {
  const scheduled = rule({ status: 'SCHEDULED', valid_from, valid_to })
  const approval = { approvers: ['approver@example.com'], fingerprint: approvalFingerprint(scheduled), approved: false }
  const document = { ...workspace(), rules: [scheduled], approvals: { a: approval }, liveRevision: 'old' }
  const pending = await prepareAutomaticPublication(document, params, { published: snapshot() })
  if (!pending) throw new Error('Pending schedules must be removed from an existing publication.')
  expect(pending.rules).toEqual([])
  expect(evaluateTotalsDetailed(cart(), context(pending)).applied).toEqual([])
  const approved = await prepareAutomaticPublication({
    ...document, approvals: { a: { ...approval, approved: true, approvedBy: 'First Reviewer', approvedAt: new Date(now).toISOString() } }
  }, params, { published: pending })
  if (!approved) throw new Error('Approved schedules must be published.')
  expect(approved.rules).toEqual([scheduled])
  const pricing = context(approved)
  expect(evaluateTotalsDetailed(cart(), pricing).applied.length).toBe(appliesNow ? 1 : 0)
  if (Date.parse(valid_from) > now) {
    expect(evaluateTotalsDetailed(cart(), { ...pricing, time: Date.parse(valid_from) - 1 }).applied).toEqual([])
    expect(evaluateTotalsDetailed(cart(), { ...pricing, time: Date.parse(valid_from) }).applied)
      .toEqual([expect.objectContaining({ id: scheduled.id, discount: 1000 })])
  }
  expect(evaluateTotalsDetailed(cart(), { ...pricing, time: Date.parse(valid_to) }).applied).toEqual([])
})

test('a first pending schedule needs no publication or Commerce lookups, but replaces a legacy active publication', async () => {
  const scheduled = rule({ status: 'SCHEDULED', category_ids: ['10'] })
  const document = { ...workspace(), rules: [scheduled], approvals: {
    a: { approvers: ['approver@example.com'], fingerprint: approvalFingerprint(scheduled), approved: false }
  } }
  expect(await prepareAutomaticPublication(document, params)).toBeNull()
  const existing = snapshot()
  expect((await prepareAutomaticPublication(document, params, { published: existing }))?.rules).toEqual([])
  expect(commerce.commerceCatalogConnection).not.toHaveBeenCalled()
})

test('a published store binding and store map are reused without Commerce calls', async () => {
  const published = snapshot({ storefront, stores: storeMap })
  const result = await prepareAutomaticPublication({
    ...workspace(), rules: [rule({ description: 'Edited label' })], liveRevision: published.revision
  }, params, { published })
  expect(result?.storefront).toEqual(storefront)
  expect(result?.revision).not.toBe(published.revision)
  expect(result?.stores).toEqual(storeMap)
  expect(commerce.commerceCatalogConnection).not.toHaveBeenCalled()
})

test('a publication made before scopes reads the store map once, and invalid scopes block publishing', async () => {
  const published = snapshot({ storefront })
  const result = await prepareAutomaticPublication({ ...workspace(), liveRevision: published.revision }, params, { published })
  expect(result?.stores).toEqual(storeMap)
  expect(commerce.commerceCatalogConnection).toHaveBeenCalledTimes(1)
  const scoped = (extra: Partial<Parameters<typeof rule>[0]>) => prepareAutomaticPublication(
    { ...workspace(), stores: storeMap, rules: [rule({ description: 'Scoped', ...extra })] }, params, { published })
  await expect(scoped({ website_ids: ['1', '3'] })).rejects.toThrow('EU Website uses EUR')
  await expect(scoped({ website_ids: ['9'] })).rejects.toThrow('no longer exists')
  await expect(scoped({ website_ids: ['1'], store_view_ids: ['3'] })).rejects.toThrow('must belong to a selected website')
  expect((await scoped({ website_ids: ['1', '2'], store_view_ids: ['2', '3'] }))?.rules[0]).toMatchObject({ store_view_ids: ['2', '3'] })
})

test('a publication from another store cannot supply the binding', async () => {
  await prepareAutomaticPublication(workspace(), params, { published: snapshot({ store_id: 2, storefront }) })
  expect(commerce.commerceCatalogConnection).toHaveBeenCalledTimes(1)
})

test('a different currency aborts publication', async () => {
  await expect(prepareAutomaticPublication({ ...workspace(), currency: 'EUR' }, params)).rejects.toMatchObject({ status: 409 })
})

test('category targeting needs the Commerce association for live lookups', async () => {
  const document = { ...workspace(), rules: [rule({ category_ids: ['10'] })] }
  await expect(prepareAutomaticPublication(document, { COMMERCE_STORE_ID: '1' })).rejects.toMatchObject({ status: 503 })
  const sku = await prepareAutomaticPublication(workspace(), { COMMERCE_STORE_ID: '1' })
  expect(sku?.storefront).toBeUndefined()
  expect((await prepareAutomaticPublication(document, params))?.storefront).toEqual(storefront)
})

test('draft-only saves without a live revision publish nothing and need no Commerce calls', async () => {
  expect(await prepareAutomaticPublication({ ...workspace(), rules: [rule({ status: 'DRAFT' })] }, params)).toBeNull()
  expect(commerce.commerceCatalogConnection).not.toHaveBeenCalled()
})

test('deactivation publishes an inactive revision without Commerce calls', async () => {
  const result = await prepareAutomaticPublication({
    ...workspace(), rules: [rule({ status: 'DRAFT' })], liveRevision: 'old-active'
  }, params, { published: snapshot({ storefront }) })
  expect(result?.rules.every(item => item.status === 'DRAFT')).toBe(true)
  expect(result?.revision).not.toBe('old-active')
  expect(commerce.commerceCatalogConnection).not.toHaveBeenCalled()
})

test('the first active Promotion Engine campaign publishes through its website end date', async () => {
  const engineProfile = promotionProfileSchema.parse({
    schemaVersion: 2, enabled: true, websiteId: 'main',
    websites: [{ id: 'main', currency: 'USD', timeZone: 'America/Los_Angeles', storeIds: [1] }],
    promotions: [{
      id: 'engine', description: 'Promotion Engine', status: 'ACTIVE', requires_redemption: false,
      valid_from: null, valid_to: '2099-01-31', priority: 1, scope: 'CART', benefit: { type: 'PERCENT', value: 10 }
    }]
  })
  const result = await prepareAutomaticPublication({ ...workspace(), rules: [], promotionProfile: engineProfile }, params)
  expect(result?.expires_at).toBe('2099-02-01T08:00:00.000Z')
})

test('enabled custom catalog-scope engine promotions cannot publish', async () => {
  const profile = promotionProfileSchema.parse({
    schemaVersion: 2, enabled: true, websiteId: 'main',
    websites: [{ id: 'main', currency: 'USD', timeZone: 'UTC', storeIds: [1] }],
    promotions: [{
      id: 'catalog', description: 'Catalog', status: 'ACTIVE', requires_redemption: false,
      valid_from: null, valid_to: null, priority: 1, scope: 'CATALOG', benefit: { type: 'PERCENT', value: 10 }
    }]
  })
  await expect(prepareAutomaticPublication({ ...workspace(), promotionProfile: profile }, params)).rejects.toThrow('catalog price rules')
})

describe('store codes recorded on the workspace', () => {
  const { currentPublication }: typeof import('../src/db/repositories/management') = require('../src/db/repositories/management')
  const { redemptionDatabase }: typeof import('./redemption-fixture') = require('./redemption-fixture')
  const codes = { storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main' }

  test('fill a publication made without them, and never replace recorded ones', async () => {
    const { db } = await redemptionDatabase()
    await db.collection('business_config').insertOne({ _id: 'current:1', snapshot: snapshot() } as never)
    expect((await currentPublication(db, 1))?.storefront).toBeUndefined()

    await db.collection('promotion_workspaces').insertOne({ _id: 'store:1', version: 1, rules: [], storefront: codes } as never)
    expect((await currentPublication(db, 1))?.storefront).toEqual(codes)

    await db.collection('business_config').updateOne({ _id: 'current:1' }, { $set: { snapshot: snapshot({ storefront }) } } as never)
    expect((await currentPublication(db, 1))?.storefront).toEqual(storefront)
  })
})
