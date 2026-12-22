import { randomUUID } from 'node:crypto'
import type { DbClient, DbCollection, Filter } from '@adobe/aio-lib-db'
import { manageCoupons } from '../src/db/repositories/coupons'
import { couponRequestSchema, couponResponseSchema, type CouponRequest } from '../src/types/coupons'
import { managedRulesSchema } from '../src/types/management'
import { pricingOfferSchema } from '../src/types/offers'
import { evaluateTotals } from '../src/engine/evaluators'
import { promotionDraft, promotionFromDraft } from '../web-src/src/promotion-form'
import { couponCreationAttempt, finishCouponCreation, initialCouponSetup } from '../web-src/src/coupon-creation'
import { couponLookupId, couponSecret } from '../src/coupons/keys'
import { publicationSchema } from '../src/types/publication'
import { testDatabase, missingDocumentError } from './database-fixture'
import type { ManagementDocument } from '../src/db/repositories/management'
import { cart, context, rule, now, snapshot } from './fixtures'
import { promotionProfileSchema } from '../src/promotion-engine/types'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { couponAuthorizationState, promotionFingerprint, withCouponAuthorization } from '../src/coupons/authorization'
import { resolveCouponInventory } from '../src/coupons/inventory'
import { CouponLedger } from '../src/coupons/ledger'
import { evaluateTotalsDetailed } from '../src/engine/evaluators'
import { evaluateCouponEligibility } from '../src/coupons/eligibility'
import { approvalFingerprint } from '../src/management/approvals'

jest.mock('../src/runtime/commerce-data', () => ({
  commerceDataClient: jest.fn(), searchCommerce: jest.fn(), refreshCommerceCatalog: jest.fn()
}))
const { prepareAutomaticPublication }: typeof import('../src/db/automatic-publication') = require('../src/db/automatic-publication')

const secret = 'ab'.repeat(32)
const document = (): ManagementDocument => ({
  _id: 'store:1', version: 1, updatedAt: new Date(now).toISOString(), updatedBy: 'test',
  rules: [rule({ id: 'coupon-rule', status: 'DRAFT', requires_redemption: true })]
})
type Stored = Record<string, unknown>
const field = (row: Stored, path: string): unknown => path.split('.').reduce<unknown>((value, key) =>
  value && typeof value === 'object' && key in value ? Reflect.get(value, key) : undefined, row)
function matches(row: Stored, filter: Stored): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (key === '$or' && Array.isArray(value)) return value.some(item => matches(row, item))
    const observed = field(row, key)
    if (value && typeof value === 'object' && '$gt' in value) return String(observed) > String(value.$gt)
    if (value && typeof value === 'object' && '$exists' in value) return (observed !== undefined) === value.$exists
    if (value && typeof value === 'object' && '$in' in value && Array.isArray(value.$in)) return value.$in.includes(observed)
    return observed === value
  })
}
function setField(row: Stored, path: string, value: unknown) {
  const keys = path.split('.')
  let target = row
  for (const key of keys.slice(0, -1)) {
    const child = target[key]
    if (!child || typeof child !== 'object') throw new Error('Unsupported test update')
    target = child as Stored
  }
  target[keys.at(-1)!] = value
}

let db: DbClient
let tables: Map<string, Map<string, Stored>>
let failInsert: ((collection: string, value: Stored) => boolean) | undefined
let failCompletion = false
let failPoolRead = false
let beforePoolUpdate: (() => void) | undefined
beforeEach(async () => {
  db = await testDatabase()
  tables = new Map()
  failInsert = undefined; failCompletion = false; failPoolRead = false; beforePoolUpdate = undefined
  const original = db.collection.bind(db)
  jest.spyOn(db, 'collection').mockImplementation(<T extends object>(name: string): DbCollection<T> => {
    const collection = original<T>(name)
    const records = tables.get(name) ?? new Map<string, Stored>()
    tables.set(name, records)
    jest.spyOn(collection, 'findOne').mockImplementation(async filter => {
      if (failPoolRead && name === 'coupon_pools') throw new Error('DATABASE_UNAVAILABLE')
      const row = [...records.values()].find(candidate => matches(candidate, filter))
      if (!row) throw missingDocumentError()
      return structuredClone(row) as T
    })
    const find = collection.find.bind(collection)
    jest.spyOn(collection, 'find').mockImplementation((filter: Filter<T> = {}) => {
      const cursor = find(filter)
      let limit = Infinity
      let sortField = '_id'
      jest.spyOn(cursor, 'limit').mockImplementation(value => { limit = value; return cursor })
      jest.spyOn(cursor, 'sort').mockImplementation(value => {
        sortField = Object.keys(value)[0] ?? '_id'
        return cursor
      })
      jest.spyOn(cursor, 'toArray').mockImplementation(async () => {
        if (failPoolRead && name === 'coupon_pools') throw new Error('DATABASE_UNAVAILABLE')
        // The real SDK returns collection documents as its generic T.
        return structuredClone([...records.values()].filter(row => matches(row, filter))
          .sort((a, b) => String(field(a, sortField)).localeCompare(String(field(b, sortField)))).slice(0, limit)) as T[]
      })
      jest.spyOn(cursor, 'close').mockResolvedValue()
      return cursor
    })
    jest.spyOn(collection, 'insertOne').mockImplementation(async input => {
      const row = structuredClone(input) as Stored
      if (failInsert?.(name, row)) throw new Error('INSERT_FAILED')
      if (records.has(String(row._id))) throw new Error('DUPLICATE_KEY')
      records.set(String(row._id), row)
      return { acknowledged: true }
    })
    jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(async (filter, update) => {
      if (name === 'coupon_pools') beforePoolUpdate?.()
      const row = [...records.values()].find(value => matches(value, filter))
      if (!row) return null
      for (const [path, value] of Object.entries(update.$set ?? {})) setField(row, path, value)
      for (const [path, value] of Object.entries(update.$inc ?? {})) setField(row, path, Number(field(row, path)) + value)
      return structuredClone(row) as T
    })
    jest.spyOn(collection, 'updateOne').mockImplementation(async (filter, update) => {
      if (failCompletion) throw new Error('COMPLETION_WRITE_FAILED')
      const row = [...records.values()].find(value => matches(value, filter))
      if (!row) return { acknowledged: true, matchedCount: 0 }
      for (const [path, value] of Object.entries(update.$set ?? {})) setField(row, path, value)
      for (const path of Object.keys(update.$unset ?? {})) delete row[path]
      return { acknowledged: true, matchedCount: 1 }
    })
    return collection
  })
})
afterEach(async () => { await db.close(); jest.restoreAllMocks() })
const run = (request: CouponRequest, store = 1, source = document(), time = now, key: unknown = secret, enabled = false) =>
  manageCoupons(db, store, 'test-admin', source, couponRequestSchema.parse(request), key, time, enabled)
async function create(type: 'SHARED' | 'UNIQUE' = 'UNIQUE') {
  const request: CouponRequest = {
    operation: 'couponCreatePool', id: randomUUID(), name: 'Coupon test pool', promotionId: 'coupon-rule',
    type, expiresAt: '2031-01-01T00:00:00Z'
  }
  return { request, pool: (await run(request)).pools[0]! }
}

const engineCoupon = () => promotionProfileSchema.parse({
  schemaVersion: 2, enabled: true, websiteId: 'main',
  websites: [{ id: 'main', currency: 'USD', timeZone: 'America/New_York', storeIds: [1] }],
  promotions: [{
    id: 'engine-coupon', description: 'Promotion Engine coupon', status: 'DRAFT', requires_redemption: true,
    valid_from: null, valid_to: null, priority: 1, scope: 'CART', benefit: { type: 'PERCENT', value: 10 }
  }]
})

test.each([0, 10])('Promotion Engine draft cart coupon freezes its exact benefit and authorizes %s percent without mutating its parent', async value => {
  const engineProfile = engineCoupon()
  engineProfile.promotions[0]!.benefit = { type: 'PERCENT', value }
  const source: ManagementDocument = { ...document(), rules: [], promotionProfile: engineProfile }
  const parent = structuredClone(engineProfile.promotions[0]!)
  const created = (await run({
    operation: 'couponCreatePool', id: randomUUID(), name: 'Promotion Engine pool', promotionId: parent.id,
    type: 'UNIQUE', expiresAt: '2031-01-01T00:00:00Z'
  }, 1, source)).pools[0]!
  const issue = { operation: 'couponIssue' as const, poolId: created.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' }
  const batch = await run(issue, 1, source)
  expect(await run(issue, 1, source)).toEqual(batch)
  const active = (await run({
    operation: 'couponActivatePool', poolId: created.id, version: 1, maximumUses: 1
  }, 1, source, now, secret, true)).pools[0]!
  expect(active.promotionHash).toBe(promotionFingerprint(parent))
  const published = compileSnapshot(snapshot({ rules: [], promotion_profile: engineProfile }))
  const codeId = couponLookupId(1, batch.batch!.codes[0]!, couponSecret(secret))
  const coupons = await resolveCouponInventory(db, published, [codeId], now)
  expect(coupons[0]!.benefit).toEqual(parent)
  const held = await new CouponLedger(db, () => now).apply({
    storeId: 1, quoteId: '1', owner: 'owner', revision: published.data.revision, cartHash: 'cart',
    requestId: randomUUID(), version: 0, coupons
  })
  const authorized = withCouponAuthorization({ snapshot: published, time: now, checkBudget: () => {} }, held, 'owner')
  expect(authorized.authorizedPromotionIds?.has(parent.id)).toBe(true)
  expect(authorized.snapshot.data.promotion_profile!.promotions[0]!.status).toBe('DRAFT')
  const evaluated = evaluateTotalsDetailed(cart(), authorized)
  expect(evaluated.applied).toEqual([expect.objectContaining({ id: parent.id, discount: value * 100 })])
  expect(evaluateCouponEligibility(cart(), authorized, coupons, evaluated)).toBe(true)
  expect(engineProfile.promotions[0]).toEqual(parent)
  const changed = compileSnapshot(snapshot({ rules: [], promotion_profile: {
    ...engineProfile, promotions: [{ ...parent, description: 'Changed frozen benefit' }]
  } }))
  expect(couponAuthorizationState({ snapshot: changed, time: now }, held, 'owner')).toBe('STALE')
  await expect(resolveCouponInventory(db, changed, coupons, now)).rejects.toMatchObject({ status: 409 })
})

test.each(['ACTIVE', 'AUTOMATIC', 'SHIPPING', 'CATALOG'] as const)('Promotion Engine %s parent cannot create a coupon pool', async unsupported => {
  const engineProfile = engineCoupon()
  if (unsupported === 'ACTIVE') engineProfile.promotions[0]!.status = 'ACTIVE'
  if (unsupported === 'AUTOMATIC') engineProfile.promotions[0]!.requires_redemption = false
  if (unsupported === 'SHIPPING') {
    engineProfile.promotions[0]!.scope = 'SHIPPING'
    engineProfile.promotions[0]!.benefit = { type: 'SHIPPING_FREE', includeSlower: false }
  }
  if (unsupported === 'CATALOG') engineProfile.promotions[0]!.scope = 'CATALOG'
  await expect(run({
    operation: 'couponCreatePool', id: randomUUID(), name: 'Unsupported Promotion Engine pool', promotionId: 'engine-coupon',
    type: 'UNIQUE', expiresAt: '2031-01-01T00:00:00Z'
  }, 1, { ...document(), rules: [], promotionProfile: engineProfile })).rejects.toMatchObject({ status: 409 })
})

test('Promotion Engine local end dates include the final website-local day while enforcing pool expiry', async () => {
  const engineProfile = engineCoupon()
  engineProfile.promotions[0]!.valid_from = '2030-01-15'
  engineProfile.promotions[0]!.valid_to = '2030-01-15'
  const source = { ...document(), rules: [], promotionProfile: engineProfile }
  const created = (await run({
    operation: 'couponCreatePool', id: randomUUID(), name: 'Local-day coupon', promotionId: 'engine-coupon',
    type: 'UNIQUE', expiresAt: '2030-01-16T05:00:00Z'
  }, 1, source)).pools[0]!
  const batch = await run({
    operation: 'couponIssue', poolId: created.id, version: 1, requestId: randomUUID(), count: 1, prefix: ''
  }, 1, source)
  await run({ operation: 'couponActivatePool', poolId: created.id, version: 1, maximumUses: 1 }, 1, source, now, secret, true)
  const published = compileSnapshot(snapshot({ rules: [], promotion_profile: engineProfile }))
  const codeId = couponLookupId(1, batch.batch!.codes[0]!, couponSecret(secret))
  expect(await resolveCouponInventory(db, published, [codeId], Date.parse('2030-01-16T04:30:00Z'))).toHaveLength(1)
  await expect(resolveCouponInventory(db, published, [codeId], Date.parse('2030-01-15T04:30:00Z')))
    .rejects.toMatchObject({ status: 409 })
  await expect(resolveCouponInventory(db, published, [codeId], Date.parse('2030-01-16T05:00:00Z')))
    .rejects.toMatchObject({ status: 409 })
})

test('coupon imports normalize codes and reject empty, oversized, duplicate or unlabelled inputs', async () => {
  const { pool } = await create()
  const request = {
    operation: 'couponImport' as const, poolId: pool.id, version: 1,
    requestId: randomUUID(), source: ' External campaign ', codes: [' save20 ', 'vendor-123']
  }
  expect(couponRequestSchema.parse(request)).toMatchObject({ source: 'External campaign', codes: ['SAVE20', 'VENDOR-123'] })
  for (const codes of [[], ['SAVE20', ' save20 '], ['bad_code'], Array(1001).fill('SAVE20')]) {
    expect(couponRequestSchema.safeParse({ ...request, codes }).success).toBe(false)
  }
  for (const source of ['', ' ', 'x'.repeat(101)]) {
    expect(couponRequestSchema.safeParse({ ...request, source }).success).toBe(false)
  }
  expect(couponRequestSchema.safeParse({ ...request, requestId: 'not-a-uuid' }).success).toBe(false)
})

test('import replays preserve inventory and reject different payloads using the same batch receipt', async () => {
  const { pool } = await create()
  const request: CouponRequest = {
    operation: 'couponImport', poolId: pool.id, version: 1, requestId: randomUUID(),
    source: 'External campaign', codes: ['SAVE20', 'VENDOR-123']
  }
  const first = await run(request)
  expect(couponResponseSchema.parse(first).batch?.codes).toEqual(request.codes)
  expect(await run(request)).toEqual(first)
  expect(await run({
    codes: [' save20 ', 'vendor-123'], source: ' External campaign ', requestId: request.requestId,
    version: 1, poolId: pool.id, operation: 'couponImport'
  })).toEqual(first)
  await expect(run({ ...request, codes: ['OTHER20'] })).rejects.toMatchObject({ status: 409 })
  await expect(run({ ...request, source: 'Different source' })).rejects.toMatchObject({ status: 409 })
  await expect(run({
    operation: 'couponIssue', poolId: pool.id, version: 1, requestId: request.requestId, count: 2, prefix: ''
  })).rejects.toMatchObject({ status: 409 })
  expect(tables.get('coupon_codes')!.size).toBe(2)
  expect(tables.get('coupon_batches')!.size).toBe(1)
  expect(tables.get('coupon_usage')?.size ?? 0).toBe(0)
  expect(first.pools[0]).toMatchObject({ status: 'DRAFT', version: 1 })
  const audit = await run({ operation: 'couponImports' }, 1, document(), now, 'not-needed-for-safe-audit')
  expect(couponResponseSchema.parse(audit).imports).toEqual([{
    source: request.source, requestId: request.requestId, poolId: pool.id,
    count: 2, status: 'COMPLETE', createdAt: new Date(now).toISOString()
  }])
  expect(audit.importsNext).toBeNull()
  const metadata = JSON.stringify([...tables.values()].flatMap(table => [...table.values()]))
  for (const code of request.codes) {
    expect(metadata).not.toContain(code)
    expect(JSON.stringify(audit)).not.toContain(code)
  }
  expect(JSON.stringify(audit)).not.toMatch(/encryptedCodes|requestHash|createdBy/)
  expect((await run({ operation: 'couponImports' }, 2)).imports).toEqual([])
})

test('concurrent imports with a reused receipt reject the losing payload without replacing the durable claim', async () => {
  const { pool } = await create()
  const request: CouponRequest = {
    operation: 'couponImport', poolId: pool.id, version: 1, requestId: randomUUID(),
    source: 'Vendor', codes: ['FIRST20']
  }
  const results = await Promise.allSettled([run(request), run({ ...request, codes: ['SECOND20'] })])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
  expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } })
  const first = results.find(result => result.status === 'fulfilled')!
  if (first.status !== 'fulfilled') throw new Error('Missing successful import')
  const batch = (await run({ operation: 'couponViewBatch', poolId: pool.id, requestId: request.requestId })).batch
  expect(batch).toEqual(first.value.batch)
  expect(tables.get('coupon_batches')!.size).toBe(1)
  expect(tables.get('coupon_codes')!.size).toBe(1)
})

test('known import collisions in this or another pool fail before claiming and never overwrite inventory', async () => {
  const { pool } = await create()
  const other = (await create()).pool
  await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' })
  const issued = [...tables.get('coupon_batches')!.keys()][0]!.split(':')[2]!
  const code = (await run({ operation: 'couponViewBatch', poolId: pool.id, requestId: issued })).batch!.codes[0]!
  const before = structuredClone([...tables.get('coupon_codes')!.values()])
  for (const target of [pool, other]) {
    await expect(run({
      operation: 'couponImport', poolId: target.id, version: 1, requestId: randomUUID(),
      source: 'Vendor', codes: ['FRESH20', code]
    })).rejects.toMatchObject({ status: 409 })
    expect(tables.get('coupon_pools')!.get(`1:${target.id}`)!.pendingBatchId).toBeUndefined()
  }
  expect([...tables.get('coupon_codes')!.values()]).toEqual(before)
  expect(tables.get('coupon_batches')!.size).toBe(1)
})

test.each(['coupon_codes', 'coupon_batches', 'completion'])('failed import %s writes resume the same encrypted request and block activation', async failure => {
  const { pool } = await create()
  const request: CouponRequest = {
    operation: 'couponImport', poolId: pool.id, version: 1, requestId: randomUUID(),
    source: 'Vendor recovery', codes: ['AAAA', 'BBBB', 'CCCC']
  }
  failInsert = (name, row) => name === failure && (failure !== 'coupon_codes' || row._id === couponLookupId(1, 'BBBB', couponSecret(secret)))
  failCompletion = failure === 'completion'
  await expect(run(request)).rejects.toThrow()
  if (failure === 'coupon_codes') expect(tables.get('coupon_codes')!.size).toBe(2)
  const locked = structuredClone(tables.get('coupon_pools')!.get(`1:${pool.id}`)!)
  const encrypted = (locked.pendingBatch as Stored).encryptedCodes
  for (const code of request.codes) expect(JSON.stringify(locked)).not.toContain(code)
  expect((await run({ operation: 'couponImports' })).imports).toEqual([{
    poolId: pool.id, requestId: request.requestId, source: request.source,
    status: 'PENDING', count: 3, createdAt: new Date(now).toISOString()
  }])
  await expect(run({ ...request, codes: ['DDDD'] })).rejects.toMatchObject({ status: 409 })
  await expect(run({
    operation: 'couponActivatePool', poolId: pool.id, version: 1, maximumUses: 1
  }, 1, document(), now, secret, true)).rejects.toMatchObject({ status: 409 })
  await expect(run({ operation: 'couponViewBatch', poolId: pool.id, requestId: request.requestId })).rejects.toMatchObject({ status: failure === 'coupon_batches' ? 404 : 409 })
  failInsert = undefined; failCompletion = false
  const resumed = await run({ operation: 'couponResumeBatch', poolId: pool.id, version: 1, requestId: request.requestId })
  expect(resumed.batch?.codes).toEqual(request.codes)
  expect((await run(request)).batch).toEqual(resumed.batch)
  expect([...tables.get('coupon_batches')!.values()][0]!.encryptedCodes).toBe(encrypted)
  expect(tables.get('coupon_codes')!.size).toBe(3)
  expect(tables.get('coupon_pools')!.get(`1:${pool.id}`)!.pendingBatchId).toBeUndefined()
  expect((await run({ operation: 'couponImports' })).imports?.[0]?.status).toBe('COMPLETE')
})

test('an import collision racing preflight fails explicitly, remains pending, and never adds duplicate capacity', async () => {
  const { pool } = await create()
  const other = (await create()).pool
  const id = couponLookupId(1, 'RACING20', couponSecret(secret))
  const rival = { _id: id, storeId: 1, poolId: other.id, batchId: `1:${other.id}:${randomUUID()}`, hint: '', createdAt: new Date(now).toISOString() }
  beforePoolUpdate = () => { tables.get('coupon_codes')!.set(id, rival) }
  const request: CouponRequest = {
    operation: 'couponImport', poolId: pool.id, version: 1, requestId: randomUUID(),
    source: 'Vendor', codes: ['RACING20', 'FRESH20']
  }
  await expect(run(request)).rejects.toMatchObject({ status: 409 })
  beforePoolUpdate = undefined
  expect(tables.get('coupon_codes')!.get(id)).toEqual(rival)
  expect(tables.get('coupon_codes')!.size).toBe(2)
  expect((await run({ operation: 'couponImports' })).imports?.[0]?.status).toBe('PENDING')
  await expect(run({ operation: 'couponResumeBatch', poolId: pool.id, version: 1, requestId: request.requestId }))
    .rejects.toMatchObject({ status: 409 })
  expect(tables.get('coupon_codes')!.get(id)).toEqual(rival)
  expect(tables.get('coupon_codes')!.size).toBe(2)
})

test('shared imports require one code and preserve the single saved code restriction', async () => {
  const { pool } = await create('SHARED')
  const request: CouponRequest = {
    operation: 'couponImport', poolId: pool.id, version: 1, requestId: randomUUID(),
    source: 'Vendor', codes: ['SHARED20']
  }
  await expect(run({ ...request, codes: ['SHARED20', 'OTHER20'] })).rejects.toMatchObject({ status: 400 })
  await run(request)
  expect(await run(request)).toMatchObject({ batch: { codes: ['SHARED20'], count: 1 } })
  await expect(run({ ...request, requestId: randomUUID(), codes: ['OTHER20'] })).rejects.toMatchObject({ status: 409 })
  expect(tables.get('coupon_codes')!.size).toBe(1)
})

test('import audit uses bounded store-wide pagination, including durable claims missing a batch row', async () => {
  const pools = (await Promise.all(Array.from({ length: 23 }, () => create()))).map(result => result.pool)
    .sort((a, b) => a.id.localeCompare(b.id))
  const receipts: string[] = []
  for (let index = 0; index < pools.length; index++) {
    const pool = pools[index]!
    const requestId = randomUUID()
    receipts.push(`${pool.id}:${requestId}`)
    failInsert = name => index % 2 === 0 && name === 'coupon_batches'
    const result = run({
      operation: 'couponImport', poolId: pool.id, version: 1, requestId,
      source: 'Vendor', codes: [`VENDOR-${index}`]
    })
    if (index % 2 === 0) await expect(result).rejects.toThrow('INSERT_FAILED')
    else await result
  }
  failInsert = undefined
  const page = couponResponseSchema.parse(await run({ operation: 'couponImports' }))
  expect(page.imports!.map(row => `${row.poolId}:${row.requestId}`)).toEqual(receipts.slice(0, 20))
  expect(page.importsNext).toBe(receipts[19])
  const rest = await run({ operation: 'couponImports', after: page.importsNext! })
  expect(rest.imports!.map(row => `${row.poolId}:${row.requestId}`)).toEqual(receipts.slice(20))
  expect(rest.importsNext).toBeNull()
  expect(couponRequestSchema.safeParse({ operation: 'couponImports', after: 'unsafe-cursor' }).success).toBe(false)
})

test('completed codes can be browsed and reopened without issuing again, including suspended/expired or archived promotions', async () => {
  const { pool } = await create()
  const requestId = randomUUID()
  const first = await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId, count: 3, prefix: 'TEST' })
  const listed = await run({ operation: 'couponBatches', poolId: pool.id })
  expect(couponResponseSchema.parse(listed).batches).toEqual([{ requestId, createdAt: new Date(now).toISOString() }])
  expect(listed.batchesNext).toBeNull()
  expect(JSON.stringify(listed)).not.toContain(first.batch!.codes[0])
  await run({ operation: 'couponSuspendPool', poolId: pool.id, version: 1 })
  const archived = { ...document(), rules: [{ ...document().rules[0]!, status: 'ARCHIVED' as const }] }
  const viewed = await run({ operation: 'couponViewBatch', poolId: pool.id, requestId }, 1, archived, Date.parse('2032-01-01T00:00:00Z'))
  expect(viewed.batch).toEqual(first.batch)
  expect(tables.get('coupon_batches')!.size).toBe(1)
  expect(tables.get('coupon_codes')!.size).toBe(3)
})
test('code browsing is store/pool scoped, rejects incomplete batches and does not decrypt with a wrong key', async () => {
  const { pool } = await create('SHARED')
  const other = await create()
  const requestId = randomUUID()
  const request: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId, count: 1, prefix: '', sharedCode: 'SAVE20' }
  failCompletion = true
  await expect(run(request)).rejects.toThrow('COMPLETION')
  expect((await run({ operation: 'couponBatches', poolId: pool.id })).batches)
    .toEqual([{ requestId, createdAt: new Date(now).toISOString(), status: 'PENDING' }])
  await expect(run({ operation: 'couponViewBatch', poolId: pool.id, requestId })).rejects.toMatchObject({ status: 409 })
  failCompletion = false
  await run(request)
  await expect(run({ operation: 'couponViewBatch', poolId: pool.id, requestId }, 2)).rejects.toMatchObject({ status: 404 })
  await expect(run({ operation: 'couponViewBatch', poolId: other.pool.id, requestId })).rejects.toMatchObject({ status: 404 })
  await expect(run({ operation: 'couponViewBatch', poolId: pool.id, requestId }, 1, document(), now, 'cd'.repeat(32))).rejects.toThrow()
  expect((await run({ operation: 'couponViewBatch', poolId: pool.id, requestId })).batch!.codes).toEqual(['SAVE20'])
})
test('saved code sets use bounded metadata pagination', async () => {
  const { pool } = await create()
  const ids = Array.from({ length: 22 }, () => randomUUID()).sort()
  for (const id of ids) {
    tables.set('coupon_batches', tables.get('coupon_batches') ?? new Map())
    tables.get('coupon_batches')!.set(`1:${pool.id}:${id}`, {
      _id: `1:${pool.id}:${id}`, storeId: 1, poolId: pool.id,
      status: 'COMPLETE', createdAt: new Date(now).toISOString()
    })
  }
  const page = await run({ operation: 'couponBatches', poolId: pool.id })
  expect(page.batches!.map(item => item.requestId)).toEqual(ids.slice(0, 20))
  expect(page.batchesNext).toBe(ids[19])
  const rest = await run({ operation: 'couponBatches', poolId: pool.id, after: page.batchesNext! })
  expect(rest.batches!.map(item => item.requestId)).toEqual(ids.slice(20))
  expect(rest.batchesNext).toBeNull()
})

test('unfinished generation can be recovered after reload without the original code settings', async () => {
  const { pool } = await create()
  const requestId = randomUUID()
  const request: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId, count: 3, prefix: 'RECOVER' }
  failInsert = (name, row) => name === 'coupon_codes' && row.hint !== undefined
  await expect(run(request)).rejects.toThrow('INSERT_FAILED')
  expect((await run({ operation: 'couponBatches', poolId: pool.id })).batches?.[0]?.status).toBe('PENDING')
  failInsert = undefined
  const resume: CouponRequest = { operation: 'couponResumeBatch', poolId: pool.id, version: 1, requestId }
  await expect(run(resume, 2)).rejects.toMatchObject({ status: 404 })
  const recovered = await run(resume)
  expect(recovered.batch?.codes).toHaveLength(3)
  expect(recovered.batch!.codes.every(code => code.startsWith('RECOVER-'))).toBe(true)
  expect((await run(request)).batch).toEqual(recovered.batch)
  expect((await run(resume)).batch).toEqual(recovered.batch)
  expect(tables.get('coupon_batches')!.size).toBe(1)
  expect(tables.get('coupon_codes')!.size).toBe(3)
  expect((await run({ operation: 'couponBatches', poolId: pool.id })).batches?.[0]?.status).toBeUndefined()
})

test.each(['SHARED', 'UNIQUE'] as const)('a failed %s batch insert keeps its encrypted request durably resumable after reload', async type => {
  const { pool } = await create(type)
  const requestId = randomUUID()
  failInsert = name => name === 'coupon_batches'
  await expect(run({
    operation: 'couponIssue', poolId: pool.id, version: 1, requestId,
    count: type === 'SHARED' ? 1 : 3, prefix: type === 'SHARED' ? '' : 'RECOVER',
    ...(type === 'SHARED' ? { sharedCode: 'RECOVER20' } : {})
  })).rejects.toThrow('INSERT_FAILED')
  expect(tables.get('coupon_batches')!.size).toBe(0)
  const locked = structuredClone(tables.get('coupon_pools')!.get(`1:${pool.id}`)!)
  expect(JSON.stringify(locked)).not.toContain('RECOVER20')
  const listed = await run({ operation: 'couponBatches', poolId: pool.id })
  expect(listed.batches).toEqual([{ requestId, status: 'PENDING', createdAt: new Date(now).toISOString() }])
  await expect(run({ operation: 'couponSuspendPool', poolId: pool.id, version: 1 })).rejects.toMatchObject({ status: 409 })
  await expect(run({ operation: 'couponActivatePool', poolId: pool.id, version: 1, maximumUses: 1 }, 1, document(), now, secret, true))
    .rejects.toMatchObject({ status: 409 })
  const resume: CouponRequest = { operation: 'couponResumeBatch', poolId: pool.id, version: 1, requestId }
  await expect(run(resume)).rejects.toThrow('INSERT_FAILED')
  expect(tables.get('coupon_pools')!.get(`1:${pool.id}`)).toEqual(locked)
  failInsert = undefined
  const recovered = await run(resume)
  expect(recovered.batch?.codes).toHaveLength(type === 'SHARED' ? 1 : 3)
  expect(recovered.batch!.codes.every(code => code.startsWith('RECOVER'))).toBe(true)
  expect([...tables.get('coupon_batches')!.values()][0]!.encryptedCodes)
    .toBe((locked.pendingBatch as Stored).encryptedCodes)
  expect(tables.get('coupon_pools')!.get(`1:${pool.id}`)!.pendingBatchId).toBeUndefined()
  expect(tables.get('coupon_pools')!.get(`1:${pool.id}`)!.pendingBatch).toBeUndefined()
  expect((await run(resume)).batch).toEqual(recovered.batch)
})

test('suspension atomically rejects a generation claim made after its initial pool read', async () => {
  const { pool } = await create()
  const stored = tables.get('coupon_pools')!.get(`1:${pool.id}`)!
  beforePoolUpdate = () => { stored.pendingBatchId = `1:${pool.id}:${randomUUID()}` }
  await expect(run({ operation: 'couponSuspendPool', poolId: pool.id, version: 1 })).rejects.toMatchObject({ status: 409 })
  expect(stored.pool).toMatchObject({ status: 'DRAFT', version: 1 })
})

test('pool activation requires the verified gate and valid server key, without changing inactive inventory', async () => {
  const { pool } = await create()
  const request: CouponRequest = { operation: 'couponActivatePool', poolId: pool.id, version: pool.version, maximumUses: 1 }
  await expect(run(request)).rejects.toMatchObject({ status: 503 })
  await expect(run(request, 1, document(), now, 'invalid-key', true)).rejects.toMatchObject({ status: 503 })
  expect((await run({ operation: 'couponPools' })).pools[0]!.status).toBe('DRAFT')
})
test('unique activation is single-use, replayable and never activates its parent draft automatically', async () => {
  const { pool } = await create()
  await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' })
  const request: CouponRequest = { operation: 'couponActivatePool', poolId: pool.id, version: pool.version, maximumUses: 1 }
  await expect(run({ ...request, maximumUses: 2 }, 1, document(), now, secret, true)).rejects.toMatchObject({ status: 400 })
  const source = document()
  const result = await run(request, 1, source, now, secret, true)
  expect(result).toMatchObject({ redemptionEnabled: true, pools: [{ status: 'ACTIVE', maximumUses: 1, version: 2 }] })
  expect(await run(request, 1, source, now, secret, true)).toEqual(result)
  expect(source.rules[0]!.status).toBe('DRAFT')
  expect(evaluateTotals(cart(), context({ rules: source.rules }))).toEqual([{ op: 'success' }])
})
test('coupon activation cannot bypass pending promotion approval, even with ready checkout and complete codes', async () => {
  const { pool } = await create()
  await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' })
  const source = document()
  const approval = {
    approvers: ['approver@example.com'], fingerprint: approvalFingerprint(source.rules[0]!),
    approved: false
  }
  source.approvals = { 'coupon-rule': approval }
  const request: CouponRequest = { operation: 'couponActivatePool', poolId: pool.id, version: 1, maximumUses: 1 }
  await expect(run(request, 1, source, now, secret, true)).rejects.toThrow('approval is pending')
  source.approvals['coupon-rule'] = {
    ...approval, approved: true, approvedBy: 'First Reviewer', approvedAt: '2026-12-02T00:00:00Z'
  }
  expect((await run(request, 1, source, now, secret, true)).pools[0]?.status).toBe('ACTIVE')
})
test('sandbox activation is restricted to designated groups and does not report general checkout enabled', async () => {
  const { pool } = await create()
  await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' })
  const request: CouponRequest = { operation: 'couponActivatePool', poolId: pool.id, version: pool.version, maximumUses: 1 }
  await expect(manageCoupons(db, 1, 'admin', document(), request, secret, now, false, [randomUUID()]))
    .rejects.toMatchObject({ status: 503 })
  const source = document()
  expect(await manageCoupons(db, 1, 'admin', source, request, secret, now, false, [pool.id]))
    .toMatchObject({ redemptionEnabled: false, pools: [{ status: 'ACTIVE' }] })
  expect(source.rules[0]!.status).toBe('DRAFT')
})
test('shared activation freezes capacity across suspension and inspection never authorizes checkout', async () => {
  const { pool } = await create('SHARED')
  await run({ operation: 'couponIssue', poolId: pool.id, version: pool.version, requestId: randomUUID(), count: 1, prefix: '', sharedCode: 'SUMMER20' })
  const activation: CouponRequest = { operation: 'couponActivatePool', poolId: pool.id, version: pool.version, maximumUses: 20 }
  const active = (await run(activation, 1, document(), now, secret, true)).pools[0]!
  expect((await run({ operation: 'couponInspect', code: 'SUMMER20' }, 1, document(), now, secret, true)).inspection)
    .toMatchObject({ inventoryStatus: 'ACTIVE', authorized: false, reason: 'INVENTORY_ONLY' })
  const suspended = (await run({ operation: 'couponSuspendPool', poolId: pool.id, version: active.version })).pools[0]!
  await expect(run({ ...activation, version: suspended.version, maximumUses: 21 }, 1, document(), now, secret, true))
    .rejects.toMatchObject({ status: 409 })
  expect((await run({ ...activation, version: suspended.version }, 1, document(), now, secret, true)).pools[0]!.maximumUses).toBe(20)
})
test('active inventory cannot issue more codes and changed benefits cannot masquerade as activation retries', async () => {
  const { pool } = await create()
  await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' })
  const activation: CouponRequest = { operation: 'couponActivatePool', poolId: pool.id, version: pool.version, maximumUses: 1 }
  const active = (await run(activation, 1, document(), now, secret, true)).pools[0]!
  await expect(run({ operation: 'couponIssue', poolId: pool.id, version: active.version, requestId: randomUUID(), count: 1, prefix: '' }))
    .rejects.toMatchObject({ status: 409 })
  await expect(run(activation, 1, { ...document(), rules: [{ ...document().rules[0]!, value: 20 }] }, now, secret, true))
    .rejects.toMatchObject({ status: 409 })
})
test('empty or partially generated groups cannot activate, even with an older completed batch', async () => {
  const { pool } = await create()
  const activation: CouponRequest = { operation: 'couponActivatePool', poolId: pool.id, version: 1, maximumUses: 1 }
  await expect(run(activation, 1, document(), now, secret, true)).rejects.toMatchObject({ status: 409 })
  await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' })
  const partial: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 2, prefix: '' }
  failCompletion = true
  await expect(run(partial)).rejects.toThrow('COMPLETION')
  await expect(run(activation, 1, document(), now, secret, true)).rejects.toMatchObject({ status: 409 })
  failCompletion = false
  await run(partial)
  expect((await run(activation, 1, document(), now, secret, true)).pools[0]!.status).toBe('ACTIVE')
})
test('saved code views and lookup distinguish redeemed, held and available codes without changing usage', async () => {
  const { pool } = await create()
  const issued = await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 3, prefix: '' })
  await run({ operation: 'couponActivatePool', poolId: pool.id, version: 1, maximumUses: 1 }, 1, document(), now, secret, true)
  const ids = issued.batch!.codes.map(code => couponLookupId(1, code, couponSecret(secret)))
  tables.set('coupon_usage', new Map([
    [ids[0]!, { _id: ids[0]!, version: 1, capacity: 1, available: 0, committed: 1, claims: {} }],
    [ids[1]!, { _id: ids[1]!, version: 1, capacity: 1, available: 0, committed: 0, claims: { held: { phase: 'HELD', expiresAt: now + 1000 } } }]
  ]))
  const before = structuredClone(tables.get('coupon_usage'))
  const viewed = await run({ operation: 'couponViewBatch', poolId: pool.id, requestId: issued.batch!.requestId })
  expect(couponResponseSchema.parse(viewed).codeUsage).toEqual([
    { state: 'REDEEMED', committed: 1, available: 0, reserved: 0 },
    { state: 'HELD', committed: 0, available: 0, reserved: 1 },
    { state: 'AVAILABLE', committed: 0, available: 1, reserved: 0 }
  ])
  expect((await run({ operation: 'couponInspect', code: issued.batch!.codes[0]! })).inspection)
    .toMatchObject({ inventoryStatus: 'ACTIVE', authorized: false, usage: { state: 'REDEEMED', available: 0 } })
  expect(tables.get('coupon_usage')).toEqual(before)
  const changed = { ...document(), rules: [{ ...document().rules[0]!, value: 17 }] }
  expect((await run({ operation: 'couponViewBatch', poolId: pool.id, requestId: issued.batch!.requestId }, 1, changed)).codeUsage![2]!.state).toBe('CHANGED')
})
test.each(['couponCreatePool', 'couponIssue', 'couponActivatePool'] as const)(
  'unified creation recovers an unknown %s response with the same identities and no duplicated codes',
  async failedOperation => {
    const promotion = { ...document().rules[0]!, valid_to: '2099-01-01T00:00:00Z' }
    const source = { ...document(), rules: [promotion] }
    const attempt = couponCreationAttempt({ ...initialCouponSetup(true), type: 'UNIQUE', count: '3', prefix: 'TEST' }, promotion, true)
    attempt.saved = true
    let failed = false
    const request = async (input: CouponRequest) => {
      const result = await run(input, 1, source, now, secret, true)
      if (!failed && input.operation === failedOperation) { failed = true; throw new Error('RESPONSE_LOST') }
      return result
    }
    await expect(finishCouponCreation(attempt, request)).rejects.toThrow('RESPONSE_LOST')
    const pool = await finishCouponCreation(attempt, request)
    expect(pool.status).toBe('ACTIVE')
    expect(tables.get('coupon_pools')!.size).toBe(1)
    expect(tables.get('coupon_batches')!.size).toBe(1)
    expect(tables.get('coupon_codes')!.size).toBe(3)
  }
)
test('unified draft generation persists a shared usage limit without activating or authorizing its codes', async () => {
  const promotion = { ...document().rules[0]!, valid_to: '2099-01-01T00:00:00Z' }
  const source = { ...document(), rules: [promotion] }
  const attempt = couponCreationAttempt({ ...initialCouponSetup(true), code: 'DRAFT25', maximumUses: '25' }, promotion, false)
  await expect(finishCouponCreation(attempt, input => run(input, 1, source))).rejects.toThrow('Save the promotion')
  attempt.saved = true
  const pool = await finishCouponCreation(attempt, input => run(input, 1, source))
  expect(pool).toMatchObject({ status: 'DRAFT', maximumUses: 25 })
  expect((await run({ operation: 'couponInspect', code: 'DRAFT25' }, 1, source)).inspection?.usage)
    .toMatchObject({ state: 'DRAFT', committed: 0, available: 25 })
})
test.each([
  ['😀', 199], ['e\u0301', 199], ['👩‍👩‍👧‍👦', 195], ['🇫🇮', 198]
] as const)('generated group names preserve the %s grapheme at the UTF-16 limit', (grapheme, length) => {
  const prefix = 'A'.repeat(Number(length))
  const promotion = { id: 'coupon-rule', description: `${prefix}${grapheme}tail`, valid_to: '2099-01-01T00:00:00Z' }
  const attempt = couponCreationAttempt({ ...initialCouponSetup(true), code: 'NAME20' }, promotion, false)
  expect(attempt.create.name).toBe(prefix)
  expect(attempt.create.name.length).toBeLessThanOrEqual(200)
  promotion.description = `${'A'.repeat(200 - grapheme.length)}${grapheme}tail`
  expect(couponCreationAttempt({ ...initialCouponSetup(true), code: 'NAME20' }, promotion, false).create.name)
    .toBe(promotion.description.slice(0, 200))
})
test('generation interlocks prevent activation until an interrupted final acknowledgement is recovered', async () => {
  const { pool } = await create()
  const requestId = randomUUID()
  await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId, count: 1, prefix: '' })
  tables.get('coupon_pools')!.get(`1:${pool.id}`)!.pendingBatchId = `1:${pool.id}:${requestId}`
  const activation: CouponRequest = { operation: 'couponActivatePool', poolId: pool.id, version: 1, maximumUses: 1 }
  await expect(run(activation, 1, document(), now, secret, true)).rejects.toMatchObject({ status: 409 })
  expect((await run({ operation: 'couponBatches', poolId: pool.id })).batches?.[0]?.status).toBe('PENDING')
  await run({ operation: 'couponResumeBatch', poolId: pool.id, version: 1, requestId })
  expect((await run(activation, 1, document(), now, secret, true)).pools[0]!.status).toBe('ACTIVE')
})
test('coupon authoring is draft-only and ordinary automatic campaigns retain their behavior', () => {
  for (const kind of ['PERCENT', 'FIXED', 'MILESTONE'] as const) {
    const draft = { ...promotionDraft(undefined, kind, now), name: 'Coupon draft', requiresRedemption: true }
    const saved = promotionFromDraft(draft, 'new')
    expect(saved).toMatchObject({ requires_redemption: true, status: 'DRAFT' })
    expect(promotionFromDraft(promotionDraft(saved), saved.id, saved)).toEqual(saved)
    expect(() => promotionFromDraft({ ...draft, status: 'ACTIVE' }, 'new')).toThrow('Draft')
  }
  expect(managedRulesSchema.parse([rule({ requires_redemption: true, status: 'DRAFT' })])).toHaveLength(1)
  expect(() => managedRulesSchema.parse([rule({ requires_redemption: true, status: 'SCHEDULED' })])).toThrow('Coupon')
  expect(evaluateTotals(cart(), context({ rules: [rule({ requires_redemption: true })] }))).toEqual([{ op: 'success' }])
  expect(evaluateTotals(cart(), context())[0]).toMatchObject({ value: { base_discount: 10 } })
})
test('ordinary publication preserves coupon drafts alongside live automatic promotions without activating them', async () => {
  const baseline = snapshot({ rules: [rule()] })
  const draft = rule({ id: 'coupon-rule', status: 'DRAFT', requires_redemption: true })
  const source = {
    ...document(), rules: [rule(), draft], config: baseline.config,
    currency: 'USD', liveRevision: baseline.revision
  }
  const published = await prepareAutomaticPublication(source, { COMMERCE_STORE_ID: '1' }, { published: baseline })
  expect(published?.rules).toEqual([rule(), draft])
  expect(evaluateTotals(cart(), context({ rules: published!.rules }))[0]).toMatchObject({ value: { base_discount: 10 } })
  const { revision: _revision, published_at: _published, ...publication } = baseline
  expect(() => publicationSchema.parse({
    ...publication,
    rules: [rule({ requires_redemption: true })], use_app_management_config: false
  })).toThrow('order-time reservation')
})
test('BOGO supports gated draft coupon activation but fees and active coupon offers reject it', () => {
  const base = {
    id: 'bogo', description: 'Coupon BOGO', status: 'DRAFT', priority: 10, skus: ['A'],
    valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z',
    type: 'BOGO', buy: 1, free: 1, requires_redemption: true
  }
  const offer = pricingOfferSchema.parse(base)
  expect(evaluateTotals(cart({ shippingAssignment: { items: [{ item_id: '1', sku: 'A', qty: 2, price: 50, base_price: 50, row_total: 100, base_row_total: 100 }] } }), context({ offers: [offer], rules: [] }))).toEqual([{ op: 'success' }])
  expect(() => pricingOfferSchema.parse({ ...base, status: 'ACTIVE' })).toThrow('checkout')
  expect(() => pricingOfferSchema.parse({
    ...base, type: 'HAZARDOUS_FEE', buy: undefined, free: undefined, amount: 5
  })).toThrow()
})
test('pool creation is idempotent and a reused ID cannot silently change its promotion or details', async () => {
  const { request, pool } = await create()
  expect((await run(request)).pools).toEqual([pool])
  await expect(run({ ...request, name: 'Different' })).rejects.toMatchObject({ status: 409 })
  expect(tables.get('coupon_pools')?.size).toBe(1)
})
test('pool creation requires saved coupon drafts and valid bounded expiry', async () => {
  const { request } = await create()
  await expect(run({ ...request, id: randomUUID() }, 1, { ...document(), rules: [rule()] })).rejects.toMatchObject({ status: 409 })
  await expect(run({ ...request, id: randomUUID(), expiresAt: new Date(now).toISOString() })).rejects.toMatchObject({ status: 400 })
  await expect(run({ ...request, id: randomUUID(), expiresAt: '2100-01-01T00:00:00Z' })).rejects.toMatchObject({ status: 400 })
})
test('issuing inventory rechecks the saved parent and stale pool versions rather than trusting submitted IDs', async () => {
  const { pool } = await create()
  const request: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' }
  await expect(run(request, 1, { ...document(), rules: [] })).rejects.toMatchObject({ status: 409 })
  await expect(run({ ...request, version: 99 })).rejects.toMatchObject({ status: 409 })
  await expect(run(request, 2)).rejects.toMatchObject({ status: 404 })
  expect(tables.get('coupon_codes')?.size ?? 0).toBe(0)
})
test('generated codes have 128-bit random suffixes, replay exactly, and are encrypted at rest', async () => {
  const { pool } = await create()
  const request: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1000, prefix: 'TEST' }
  const result = await run(request)
  expect(couponResponseSchema.parse(result).redemptionEnabled).toBe(false)
  expect(result.batch?.codes).toHaveLength(1000)
  expect(new Set(result.batch?.codes).size).toBe(1000)
  expect(result.batch?.codes.every(code => /^TEST-(?:[A-F0-9]{8}-){3}[A-F0-9]{8}$/.test(code))).toBe(true)
  expect((await run(request)).batch).toEqual(result.batch)
  const stored = JSON.stringify([...tables.values()].flatMap(table => [...table.values()]))
  expect(stored).not.toContain(result.batch!.codes[0]!)
  expect(stored).not.toContain(secret)
  await expect(run({ ...request, count: 999 })).rejects.toMatchObject({ status: 409 })
})
test('concurrent retries converge to one batch and one code inventory', async () => {
  const { pool } = await create()
  const request: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 10, prefix: '' }
  const results = await Promise.all(Array.from({ length: 10 }, () => run(request)))
  expect(results.every(result => JSON.stringify(result.batch) === JSON.stringify(results[0]!.batch))).toBe(true)
  expect(tables.get('coupon_batches')?.size).toBe(1)
  expect(tables.get('coupon_codes')?.size).toBe(10)
})
test('partial code writes resume from the persisted batch without regeneration', async () => {
  const { pool } = await create()
  const request: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 30, prefix: '' }
  let writes = 0
  failInsert = name => name === 'coupon_codes' && ++writes > 5
  await expect(run(request)).rejects.toThrow('INSERT_FAILED')
  const encrypted = [...tables.get('coupon_batches')!.values()][0]!.encryptedCodes
  expect(tables.get('coupon_codes')?.size).toBe(5)
  failInsert = undefined
  const result = await run(request)
  expect(result.batch?.codes).toHaveLength(30)
  expect(tables.get('coupon_codes')?.size).toBe(30)
  expect([...tables.get('coupon_batches')!.values()][0]!.encryptedCodes).toBe(encrypted)
})
test('lost completion write retries safely and an unavailable database is never treated as missing inventory', async () => {
  const { pool } = await create()
  const request: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' }
  failCompletion = true
  await expect(run(request)).rejects.toThrow('COMPLETION_WRITE_FAILED')
  failCompletion = false
  expect((await run(request)).batch?.count).toBe(1)
  expect(tables.get('coupon_codes')?.size).toBe(1)
  failPoolRead = true
  await expect(run({ operation: 'couponPools' })).rejects.toThrow('DATABASE_UNAVAILABLE')
})
test('a different encryption key cannot replay an existing batch as new successful inventory', async () => {
  const { pool } = await create()
  const request: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' }
  await run(request)
  await expect(run(request, 1, document(), now, 'cd'.repeat(32))).rejects.toMatchObject({ status: 409 })
  expect(tables.get('coupon_codes')?.size).toBe(1)
})
test('shared pools accept only one fixed normalized code and cannot overwrite codes across pools', async () => {
  const { pool } = await create('SHARED')
  const request: CouponRequest = {
    operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '', sharedCode: ' summer20 '
  }
  expect((await run(request)).batch?.codes).toEqual(['SUMMER20'])
  expect((await run(request)).batch?.codes).toEqual(['SUMMER20'])
  await expect(run({ ...request, requestId: randomUUID(), sharedCode: 'WINTER20' })).rejects.toMatchObject({ status: 409 })
  const other = await create('SHARED')
  await expect(run({ ...request, poolId: other.pool.id, requestId: randomUUID() })).rejects.toMatchObject({ status: 409 })
  expect(tables.get('coupon_codes')?.size).toBe(1)
})
test('inspection never authorizes checkout, respects expiry/suspension, and is store-scoped', async () => {
  const { pool } = await create('SHARED')
  await run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '', sharedCode: 'SAVE20' })
  const inspect: CouponRequest = { operation: 'couponInspect', code: 'save20' }
  expect((await run(inspect)).inspection).toMatchObject({ authorized: false, inventoryStatus: 'DRAFT' })
  expect((await run(inspect, 2)).inspection).toMatchObject({ authorized: false, inventoryStatus: 'NOT_FOUND' })
  expect((await run(inspect, 1, document(), Date.parse(pool.expiresAt))).inspection?.inventoryStatus).toBe('EXPIRED')
  await run({ operation: 'couponSuspendPool', poolId: pool.id, version: 1 })
  expect((await run(inspect)).inspection?.inventoryStatus).toBe('SUSPENDED')
  await expect(run({ operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '', sharedCode: 'SAVE20' })).rejects.toMatchObject({ status: 409 })
  await expect(run({ operation: 'couponSuspendPool', poolId: pool.id, version: 99 })).rejects.toMatchObject({ status: 409 })
})
test('pool pagination is bounded and scoped to the deployment store', async () => {
  for (let i = 0; i < 53; i++) await create()
  const first = await run({ operation: 'couponPools' })
  expect(first.pools).toHaveLength(50)
  expect(first.next).not.toBeNull()
  const second = await run({ operation: 'couponPools', after: first.next! })
  expect(second.pools).toHaveLength(3)
  expect(second.next).toBeNull()
  expect((await run({ operation: 'couponPools' }, 2)).pools).toHaveLength(0)
})
test('limits, unsupported lifecycle fields, malformed codes and missing encryption configuration fail explicitly', async () => {
  const { pool } = await create()
  const request: CouponRequest = { operation: 'couponIssue', poolId: pool.id, version: 1, requestId: randomUUID(), count: 1, prefix: '' }
  await expect(run(request, 1, document(), now, null)).rejects.toMatchObject({ status: 503 })
  await expect(run(request, 1, document(), now, 'invalid')).rejects.toMatchObject({ status: 503 })
  expect(() => couponRequestSchema.parse({ ...request, count: 1001 })).toThrow()
  expect(() => couponRequestSchema.parse({ operation: 'couponInspect', code: '<script>' })).toThrow()
  expect(() => couponRequestSchema.parse({ operation: 'couponCommit', orderId: 'fake' })).toThrow()
  const { request: createRequest } = await create()
  expect(() => couponRequestSchema.parse({ ...createRequest, status: 'ACTIVE' })).toThrow()
})
