import type { DbClient, DbCollection } from '@adobe/aio-lib-db'
import { testDatabase } from './database-fixture'
import type { ManagementDocument } from '../src/db/repositories/management'
import { managedRulesSchema, managerStateSchema, rolloutInProgress } from '../src/types/management'
import { lifecycle, discountLabel, sameRule, managementRequest, commerceStatus, commerceSearch, type ConnectionSettings } from '../web-src/src/management'
import type { RuntimeParams } from '../src/types/webhooks'
import { rule, snapshot, storeMap } from './fixtures'
import { pricingOfferSchema } from '../src/types/offers'
import type { Snapshot } from '../src/types/rules'
import { defaultConfig } from '../src/types/config'
import { emptyPresentation } from '../src/types/presentation'
import { approvalFingerprint, approvalStates, updateApprovalRequests } from '../src/management/approvals'
import { approvalRequestsSchema, promotionApprovalSchema, type PromotionApproval } from '../src/types/approvals'

jest.mock('../src/runtime/management-auth', () => ({
  ...jest.requireActual('../src/runtime/management-auth'), authorizeManager: jest.fn()
}))
jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
jest.mock('../src/runtime/commerce-instance', () => ({
  commerceInstance: jest.fn(async () => ({
    baseUrl: 'https://na1-sandbox.api.commerce.adobe.com/associated-tenant', source: 'association'
  }))
}))
jest.mock('../src/db/documents', () => ({ ...jest.requireActual('../src/db/documents'), findDocument: jest.fn() }))
jest.mock('../src/runtime/free-shipping', () => ({ ...jest.requireActual('../src/runtime/free-shipping'), syncFreeShipping: jest.fn() }))
jest.mock('../src/db/repositories/management', () => ({
  ...jest.requireActual('../src/db/repositories/management'),
  workspace: jest.fn(), currentPublication: jest.fn(), managementCollection: jest.fn()
}))
jest.mock('../src/db/repositories/publications', () => ({ savePublication: jest.fn(), saveImmutablePublication: jest.fn() }))
jest.mock('../src/db/repositories/presentation', () => ({
  readPromotionPresentation: jest.fn(), savePromotionPresentation: jest.fn()
}))
jest.mock('../src/runtime/dashboard', () => ({ readDashboard: jest.fn() }))
jest.mock('../src/runtime/native-catalog', () => ({ manageNativeCatalog: jest.fn() }))
jest.mock('../src/db/repositories/coupons', () => ({
  ...jest.requireActual('../src/db/repositories/coupons'), manageCoupons: jest.fn()
}))
jest.mock('../src/runtime/commerce-data', () => ({
  commerceDataClient: jest.fn(async () => ({ client: {}, connection: {
    baseUrl: 'https://na1-sandbox.api.commerce.adobe.com/test', source: 'association', storeCode: 'default',
    currency: 'USD', workspaceAvailable: true, webhooks: []
  } })),
  searchCommerce: jest.fn(), commerceWebhooks: jest.fn(async () => []), commerceCatalogConnection: jest.fn(),
  workspaceAvailable: jest.fn(async () => true)
}))
const authentication = jest.mocked(require('../src/runtime/management-auth') as typeof import('../src/runtime/management-auth'))
const connection = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const documents = jest.mocked(require('../src/db/documents') as typeof import('../src/db/documents'))
const repository = jest.mocked(require('../src/db/repositories/management') as typeof import('../src/db/repositories/management'))
const publications = jest.mocked(require('../src/db/repositories/publications') as typeof import('../src/db/repositories/publications'))
const presentations = jest.mocked(require('../src/db/repositories/presentation') as typeof import('../src/db/repositories/presentation'))
const commerce = jest.mocked(require('../src/runtime/commerce-data') as typeof import('../src/runtime/commerce-data'))
const reporting = jest.mocked(require('../src/runtime/dashboard') as typeof import('../src/runtime/dashboard'))
const nativeCatalog = jest.mocked(require('../src/runtime/native-catalog') as typeof import('../src/runtime/native-catalog'))
const freeShipping = jest.mocked(require('../src/runtime/free-shipping') as typeof import('../src/runtime/free-shipping'))
const coupons = jest.mocked(require('../src/db/repositories/coupons') as typeof import('../src/db/repositories/coupons'))
const { main }: typeof import('../actions/promotions-admin') = require('../actions/promotions-admin')
const { authorizeManager, ManagementError } = jest.requireActual<typeof import('../src/runtime/management-auth')>('../src/runtime/management-auth')
const { assertEditable } = jest.requireActual<typeof import('../src/db/repositories/management')>('../src/db/repositories/management')
let db: DbClient
let collection: DbCollection<ManagementDocument>
beforeAll(async () => {
  db = await testDatabase()
  collection = db.collection<ManagementDocument>('promotion_workspaces')
})
const document = (): ManagementDocument => ({
  _id: 'store:1', version: 3, rules: [rule()], updatedAt: new Date().toISOString(), updatedBy: 'test-user'
})
const params = (body: object): RuntimeParams => ({
  __ow_method: 'post', __ow_body: Buffer.from(JSON.stringify(body)).toString('base64'),
  COMMERCE_STORE_ID: '1', MANAGEMENT_UI_ORIGIN: 'http://127.0.0.1:4175',
  __ow_headers: { origin: 'http://127.0.0.1:4175', authorization: 'Bearer test-token' }
})

afterEach(() => { jest.restoreAllMocks() })

test('management auth requires an IMS client, not an individual user allowlist', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch')
  await expect(authorizeManager(params({}))).rejects.toMatchObject({ status: 503 })
  expect(fetch).not.toHaveBeenCalled()
})
test('management auth accepts an IMS identity with verified tenant admin access without an allowlist', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ valid: true }))
    .mockResolvedValueOnce(Response.json({ userId: 'approved@AdobeID' }))
    .mockResolvedValueOnce(Response.json(['Magento_Backend']))
  const input = { ...params({}), MANAGEMENT_IMS_CLIENT_ID: 'client' }
  await expect(authorizeManager(input)).resolves.toEqual({ id: 'approved@AdobeID' })
  expect(fetch.mock.calls[0]?.[0]).toBe('https://ims-na1.adobelogin.com/ims/validate_token/v1')
  expect(fetch.mock.calls[0]?.[1]?.body?.toString()).toContain('client_id=client')
  expect(fetch.mock.calls[2]?.[0]).toBe('https://na1-sandbox.api.commerce.adobe.com/associated-tenant/V1/modules')
  expect(fetch.mock.calls[2]?.[1]).toMatchObject({
    headers: {
      Authorization: input.__ow_headers?.authorization, 'x-api-key': 'client'
    },
    redirect: 'error'
  })
})
test.each([true, 'true', false, 'false', undefined])('approval identity uses only an IMS-verified email (%s)', async emailVerified => {
  jest.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ valid: true }))
    .mockResolvedValueOnce(Response.json({ userId: 'approved@AdobeID', email: 'APPROVER@example.com', emailVerified }))
    .mockResolvedValueOnce(Response.json(['Magento_Backend']))
  const identity = await authorizeManager({ ...params({}), MANAGEMENT_IMS_CLIENT_ID: 'client' })
  expect(identity).toEqual({ id: 'approved@AdobeID', email: emailVerified === true || emailVerified === 'true' ? 'approver@example.com' : undefined })
})
test.each([
  { profile: { name: ' Second Reviewer ', first_name: 'Other', last_name: 'Name' }, name: 'Second Reviewer' },
  { profile: { name: ' ', first_name: ' Second ', last_name: ' Reviewer ' }, name: 'Second Reviewer' }
])('management identity reads the approving name from the authenticated IMS profile ($profile)', async ({ profile, name }) => {
  jest.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ valid: true }))
    .mockResolvedValueOnce(Response.json({ userId: 'approved@AdobeID', ...profile }))
    .mockResolvedValueOnce(Response.json(['Magento_Backend']))
  await expect(authorizeManager({ ...params({}), MANAGEMENT_IMS_CLIENT_ID: 'client' }))
    .resolves.toMatchObject({ id: 'approved@AdobeID', name })
})
test('a different Commerce administrator is accepted even if a stale allowlist excludes them', async () => {
  jest.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ valid: true }))
    .mockResolvedValueOnce(Response.json({ userId: 'other@AdobeID' }))
    .mockResolvedValueOnce(Response.json(['Magento_Backend']))
  await expect(authorizeManager({
    ...params({}), MANAGEMENT_IMS_CLIENT_ID: 'client', MANAGEMENT_ALLOWED_USERS: 'approved@AdobeID'
  })).resolves.toEqual({ id: 'other@AdobeID' })
})
test.each([401, 403])('a valid Adobe user without tenant admin access is denied (%s)', async status => {
  const fetch = jest.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ valid: true }))
    .mockResolvedValueOnce(Response.json({ userId: 'other@AdobeID' }))
    .mockResolvedValueOnce(new Response(null, { status }))
  await expect(authorizeManager({ ...params({}), MANAGEMENT_IMS_CLIENT_ID: 'client',
    AIO_COMMERCE_AUTH_IMS_CLIENT_SECRETS: 'server-secret',
    __ow_headers: { authorization: 'Bearer caller-token', 'x-gw-ims-org-id': 'claimed-org' }
  })).rejects.toMatchObject({ status: 403 })
  expect(fetch.mock.calls[2]?.[1]?.headers).toEqual({ Authorization: 'Bearer caller-token', 'x-api-key': 'client' })
})
test.each([new Response(null, { status: 500 }), Response.json({ modules: [] }), Response.json([])])(
  'Commerce failures and unexpected response shapes fail closed', async response => {
    jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ valid: true }))
      .mockResolvedValueOnce(Response.json({ userId: 'other@AdobeID' }))
      .mockResolvedValueOnce(response)
    await expect(authorizeManager({ ...params({}), MANAGEMENT_IMS_CLIENT_ID: 'client' }))
      .rejects.toMatchObject({ status: 503 })
  }
)
test('expired IMS tokens and unexpected upstream response shapes fail closed', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ valid: false }))
  const input = { ...params({}), MANAGEMENT_IMS_CLIENT_ID: 'client', MANAGEMENT_ALLOWED_USERS: 'approved@AdobeID' }
  await expect(authorizeManager(input)).rejects.toMatchObject({ status: 401 })
  fetch.mockResolvedValueOnce(Response.json({ unexpected: true }))
  await expect(authorizeManager(input)).rejects.toMatchObject({ status: 503 })
})
test('schema forbids duplicate promotion IDs and unsupported features', () => {
  expect(() => managedRulesSchema.parse([rule(), rule()])).toThrow('unique')
  expect(() => managedRulesSchema.parse([rule({ scope: 'SHIPPING' })])).toThrow('not supported')
  expect(() => managedRulesSchema.parse([rule({ requires_redemption: true })])).toThrow('activate their codes in Coupons')
  expect(() => managedRulesSchema.parse([rule({ kind: 'MILESTONE', milestones: [] })])).toThrow('thresholds')
  expect(() => managedRulesSchema.parse([rule({ kind: 'MILESTONE', milestones: [
    { threshold: 100, discount: 10 }, { threshold: 100, discount: 20 }
  ] })])).toThrow('thresholds')
})
test('workspace edits reject stale versions and uncertain or running deployments', () => {
  expect(() => assertEditable(document(), 2)).toThrow('Reload')
  for (const status of ['QUEUED', 'RUNNING', 'DISPATCH_UNKNOWN'] as const) {
    const rollout = { id: 'rollout', revision: 'r', status, requestedAt: '', requestedBy: '' }
    expect(rolloutInProgress(rollout)).toBe(true)
    expect(() => assertEditable({ ...document(), rollout }, 3)).toThrow('pending')
  }
  expect(() => assertEditable(document(), 3)).not.toThrow()
})

describe('management action', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.spyOn(authentication, 'authorizeManager').mockResolvedValue({ id: 'approved@AdobeID', email: 'approver@example.com' })
    jest.spyOn(connection, 'connectDatabase').mockResolvedValue(db)
    jest.spyOn(repository, 'workspace').mockResolvedValue(document())
    jest.spyOn(repository, 'currentPublication').mockResolvedValue(snapshot())
    jest.spyOn(repository, 'managementCollection').mockReturnValue(collection)
    jest.spyOn(publications, 'savePublication').mockResolvedValue(undefined)
    jest.spyOn(publications, 'saveImmutablePublication').mockResolvedValue(undefined)
  })
  const approvalFor = (campaign = rule({ status: 'DRAFT' })): PromotionApproval => ({
    approvers: ['approver@example.com', 'second@example.com'], fingerprint: approvalFingerprint(campaign),
    approved: false
  })
  const pendingDocument = (): ManagementDocument => ({
    ...document(), rules: [rule({ status: 'DRAFT' })], approvals: { a: approvalFor() }
  })
  // Returns the workspace as the database would after applying the update.
  const savedFrom = (base: ManagementDocument) =>
    (async (_filter: unknown, update: { $set?: Partial<ManagementDocument> }) => ({ ...base, ...update.$set, version: base.version + 1 })) as never
  test('approval state requires a timestamp and approving user exactly when approved', () => {
    const approvedAt = '2026-12-02T00:00:00Z'
    const approvedBy = 'First Reviewer'
    expect(() => promotionApprovalSchema.parse({ ...approvalFor(), approved: true, approvedBy })).toThrow('Approval time')
    expect(() => promotionApprovalSchema.parse({ ...approvalFor(), approvedAt })).toThrow('Approval time')
    expect(() => promotionApprovalSchema.parse({ ...approvalFor(), approved: true, approvedAt })).toThrow('Approving user')
    expect(() => promotionApprovalSchema.parse({ ...approvalFor(), approvedBy })).toThrow('Approving user')
    expect(() => promotionApprovalSchema.parse({ ...approvalFor(), approved: true, approvedAt, approvedBy })).not.toThrow()
    expect(() => promotionApprovalSchema.parse({ ...approvalFor(), approved: true, approvedAt, approvedBy: '' })).toThrow()
  })
  test.each(['constructor', 'toString'])('approval lookup handles promotion ID %s without inheriting a request', id => {
    const campaign = rule({ id, status: 'DRAFT' })
    const source = { ...document(), rules: [campaign], approvals: {} }
    expect(updateApprovalRequests(source, source.rules, {})).toEqual({})
    expect(approvalStates(source, 'approver@example.com')).toEqual({})
    const changes = approvalRequestsSchema.parse({ [id]: ['approver@example.com'] })
    const approvals = updateApprovalRequests(source, source.rules, changes)
    expect(approvalStates({ ...source, approvals }, 'approver@example.com')).toMatchObject({
      [id]: { approvers: ['approver@example.com'], canApprove: true }
    })
  })
  test('load exposes Approve eligibility only for pending recipients with a verified email', async () => {
    const pending = pendingDocument()
    repository.workspace.mockResolvedValue(pending)
    const loaded = await main(params({ operation: 'load' }))
    expect(loaded.body).toMatchObject({ approvals: { a: { ...approvalFor(), canApprove: true } } })
    expect(loaded.body).not.toHaveProperty('rules.0.approval')
    for (const email of ['unrequested@example.com', undefined]) {
      authentication.authorizeManager.mockResolvedValueOnce({ id: 'other', email })
      expect((await main(params({ operation: 'load' }))).body).toMatchObject({ approvals: { a: { canApprove: false } } })
    }
    repository.workspace.mockResolvedValue({ ...pending, rules: [rule({ status: 'ARCHIVED' })] })
    expect((await main(params({ operation: 'load' }))).body).toMatchObject({ approvals: { a: { canApprove: false } } })
  })
  test('saving approval requests stores them with the rules and omission cannot clear a pending request', async () => {
    const pending = pendingDocument()
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(savedFrom(pending))
    const requested = await main(params({
      operation: 'save', version: 3, rules: pending.rules,
      approvalRequests: { a: ['SECOND@example.com', 'approver@example.com', 'second@example.com'] }
    }))
    expect(requested.statusCode).toBe(200)
    expect(update).toHaveBeenCalledWith({ _id: 'store:1', version: 3 }, expect.objectContaining({
      $set: expect.objectContaining({ rules: pending.rules, approvals: { a: {
        approvers: ['approver@example.com', 'second@example.com'], approved: false,
        fingerprint: approvalFingerprint(pending.rules[0]!)
      } } })
    }), { returnDocument: 'after' })
    repository.workspace.mockResolvedValue(pending)
    update.mockClear()
    const denied = await main(params({ operation: 'save', version: 3, rules: [rule({ status: 'ACTIVE' })] }))
    expect(denied.statusCode).toBe(409)
    expect(update).not.toHaveBeenCalled()
    expect((await main(params({ operation: 'save', version: 3, rules: pending.rules, approvalRequests: { a: [] } }))).statusCode).toBe(400)
    const deleted = await main(params({ operation: 'save', version: 3, rules: [] }))
    expect(deleted.statusCode).toBe(200)
    expect(update.mock.calls.at(-1)?.[1].$set).toMatchObject({ rules: [], approvals: {} })
  })
  test('either requested approver can approve atomically, without enabling the promotion', async () => {
    const pending = pendingDocument()
    repository.workspace.mockResolvedValue(pending)
    authentication.authorizeManager.mockResolvedValue({ id: 'second-user', email: 'second@example.com', name: 'Second Reviewer' })
    const approved: ManagementDocument = { ...pending, version: 4, approvals: {
      a: { ...approvalFor(), approved: true, approvedBy: 'Second Reviewer', approvedAt: new Date().toISOString() }
    } }
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue(approved)
    const result = await main(params({ operation: 'approvePromotion', version: 3, promotionId: 'a' }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toMatchObject({
      rules: [{ status: 'DRAFT' }],
      approvals: { a: { canApprove: false, approved: true, approvedBy: 'Second Reviewer', approvedAt: expect.any(String) } }
    })
    expect(update).toHaveBeenCalledWith(
      { _id: 'store:1', version: 3 },
      expect.objectContaining({ $inc: { version: 1 }, $set: expect.objectContaining({
        approvals: { a: { ...approvalFor(), approved: true, approvedBy: 'Second Reviewer', approvedAt: expect.any(String) } }
      }) }),
      { returnDocument: 'after' }
    )
    repository.workspace.mockResolvedValue(approved)
    expect((await main(params({ operation: 'approvePromotion', version: 4, promotionId: 'a' }))).statusCode).toBe(403)
    update.mockResolvedValue(null)
    repository.workspace.mockResolvedValue(pending)
    expect((await main(params({ operation: 'approvePromotion', version: 3, promotionId: 'a' }))).statusCode).toBe(409)
    expect((await main(params({ operation: 'approvePromotion', version: 2, promotionId: 'a' }))).statusCode).toBe(409)
  })
  test('approval records the verified email when the authenticated profile has no name', async () => {
    const pending = pendingDocument()
    repository.workspace.mockResolvedValue(pending)
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(savedFrom(pending))
    const result = await main(params({ operation: 'approvePromotion', version: 3, promotionId: 'a' }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toMatchObject({ approvals: { a: { approvedBy: 'approver@example.com' } } })
    expect(update.mock.calls[0]?.[1].$set).toMatchObject({
      approvals: { a: { ...approvalFor(), approved: true, approvedBy: 'approver@example.com', approvedAt: expect.any(String) } }
    })
  })
  test('unrequested users, missing verified email and forged identities cannot approve', async () => {
    repository.workspace.mockResolvedValue(pendingDocument())
    const update = jest.spyOn(collection, 'findOneAndUpdate')
    for (const email of ['other@example.com', undefined]) {
      authentication.authorizeManager.mockResolvedValueOnce({ id: 'other', email })
      expect((await main(params({ operation: 'approvePromotion', version: 3, promotionId: 'a' }))).statusCode).toBe(403)
    }
    expect((await main(params({
      operation: 'approvePromotion', version: 3, promotionId: 'a', email: 'approver@example.com'
    }))).statusCode).toBe(400)
    expect((await main(params({
      operation: 'approvePromotion', version: 3, promotionId: 'a', approvedBy: 'Forged Reviewer'
    }))).statusCode).toBe(400)
    expect((await main(params({
      operation: 'save', version: 3, rules: pendingDocument().rules,
      approvals: { a: { approved: true, approvedAt: new Date().toISOString() } }
    }))).statusCode).toBe(400)
    expect((await main(params({
      operation: 'save', version: 3, rules: pendingDocument().rules.map(rule => ({
        ...rule, approval: { ...approvalFor(rule), approved: true, approvedBy: 'Forged Reviewer', approvedAt: new Date().toISOString(), canApprove: true }
      }))
    }))).statusCode).toBe(400)
    expect(update).not.toHaveBeenCalled()
  })
  test('scheduled approval requests save and approve without changing status or dates', async () => {
    const scheduled = rule({ status: 'SCHEDULED', valid_from: '2030-01-01T00:00:00Z', valid_to: '2030-02-01T00:00:00Z' })
    const pending = { ...document(), rules: [scheduled], approvals: { a: approvalFor(scheduled) } }
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(savedFrom(pending))
    const saved = await main(params({
      operation: 'save', version: 3, rules: [scheduled], approvalRequests: { a: approvalFor().approvers }
    }))
    expect(saved.statusCode).toBe(200)
    expect(saved.body).toMatchObject({ rules: [scheduled], approvals: { a: { approved: false, canApprove: true } } })
    expect(publications.saveImmutablePublication).toHaveBeenLastCalledWith(db, expect.objectContaining({ rules: [] }))
    repository.workspace.mockResolvedValue(pending)
    update.mockClear()
    const approved = await main(params({ operation: 'approvePromotion', version: 3, promotionId: scheduled.id }))
    expect(approved.statusCode).toBe(200)
    expect(approved.body).toMatchObject({ rules: [scheduled], approvals: { a: { approved: true, canApprove: false } } })
    expect(publications.saveImmutablePublication).toHaveBeenLastCalledWith(db, expect.objectContaining({ rules: [scheduled] }))
    expect(update.mock.calls[0]?.[1].$set).toMatchObject({ rules: [scheduled] })
    expect(update.mock.calls[0]?.[1].$set).not.toHaveProperty('rules.0.approval')
  })
  test('editing an approved schedule requests approval again and removes it from publication', async () => {
    const scheduled = rule({ status: 'SCHEDULED' })
    const approved = {
      ...document(), rules: [scheduled],
      approvals: { a: { ...approvalFor(scheduled), approved: true, approvedBy: 'First Reviewer', approvedAt: '2026-12-02T00:00:00Z' } }
    }
    const edited = { ...scheduled, value: 25 }
    repository.workspace.mockResolvedValue(approved)
    jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(savedFrom(approved))
    const result = await main(params({ operation: 'save', version: 3, rules: [edited] }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toMatchObject({ rules: [edited], approvals: { a: { approved: false, canApprove: true } } })
    expect(result.body).not.toHaveProperty('approvals.a.approvedAt')
    expect(result.body).not.toHaveProperty('approvals.a.approvedBy')
    expect(publications.saveImmutablePublication).toHaveBeenLastCalledWith(db, expect.objectContaining({ rules: [] }))
  })
  test('manual deployment also excludes scheduled promotions awaiting approval', async () => {
    const scheduled = rule({ status: 'SCHEDULED', category_ids: ['10'] })
    const pending = { ...document(), rules: [scheduled], approvals: { a: approvalFor(scheduled) } }
    repository.workspace.mockResolvedValue(pending)
    jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...pending, version: 4 })
    documents.findDocument.mockResolvedValue({ ...pending, version: 4 })
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))
    const result = await main({
      ...params({ operation: 'deploy', version: 3, expiresAt: '2099-01-01T00:00:00Z' }),
      ROLLOUT_GITHUB_TOKEN: 'test-secret', ROLLOUT_GITHUB_REPOSITORY: 'owner/repo'
    })
    expect(result.statusCode).toBe(200)
    expect(publications.savePublication).toHaveBeenCalledWith(db, expect.objectContaining({ rules: [] }))
  })
  test('approval permits activation of the reviewed content, but edits reset approval and block publication', async () => {
    const pending = pendingDocument()
    const approved = { ...pending, approvals: { a: { ...approvalFor(), approved: true, approvedBy: 'First Reviewer', approvedAt: '2026-12-02T00:00:00Z' } } }
    repository.workspace.mockResolvedValue(approved)
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...approved, version: 4, rules: [rule()] })
    const enabled = await main(params({ operation: 'save', version: 3, rules: [rule()] }))
    expect(enabled.statusCode).toBe(200)
    expect(enabled.body).toMatchObject({ approvals: { a: { approvedBy: 'First Reviewer' } } })
    expect(update.mock.calls[0]?.[1].$set).toMatchObject({ approvals: approved.approvals })
    update.mockClear()
    const edited = rule({ value: 25 })
    expect((await main(params({ operation: 'save', version: 3, rules: [edited] }))).statusCode).toBe(409)
    expect(update).not.toHaveBeenCalled()
    const changed = updateApprovalRequests(approved, [{ ...edited, status: 'DRAFT' }], {})
    expect(changed.a?.approved).toBe(false)
    expect(changed.a?.approvedAt).toBeUndefined()
    expect(changed.a?.approvedBy).toBeUndefined()
    const reassigned = updateApprovalRequests(approved, pending.rules, approvalRequestsSchema.parse({ a: ['other@example.com'] }))
    expect(reassigned.a?.approved).toBe(false)
    expect(reassigned.a?.approvedAt).toBeUndefined()
    expect(reassigned.a?.approvedBy).toBeUndefined()
    expect(approvalStates({ ...approved, approvals: reassigned }, 'approver@example.com').a?.canApprove).toBe(false)
  })
  test('loads saved rules but never claims the baseline publication is deployed', async () => {
    const result = await main(params({ operation: 'load' }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toMatchObject({ version: 3, liveRevision: null, liveExpiresAt: null, rolloutConfigured: false })
    expect(result.body).not.toHaveProperty('catalog')
    expect(result.body).toHaveProperty('approvals', {})
    expect(result.headers.Vary).toBe('Origin')
    expect(Object.keys(result.headers).filter(key => key.toLowerCase().startsWith('access-control-'))).toEqual([])
  })
  test('native catalog operations require existing admin authorization and never publish cart workspace data', async () => {
    nativeCatalog.manageNativeCatalog.mockResolvedValueOnce({
      websiteId: 1, storeCode: 'default', currency: 'USD', stores: [], allowedWebsiteIds: [1],
      metadata: { simple_actions: ['by_percent'], condition_attributes: [] },
      rules: [], fingerprints: {}, page: 1, pageSize: 25, total: 0,
      activationReady: false, activationMessage: 'Select the Commerce price basis before activation.'
    })
    const request = { operation: 'nativeCatalogList' }
    expect((await main(params(request))).statusCode).toBe(200)
    expect(nativeCatalog.manageNativeCatalog).toHaveBeenCalledWith(db, expect.objectContaining({ COMMERCE_STORE_ID: '1' }), request)
    expect(repository.workspace).not.toHaveBeenCalled()
    expect(publications.saveImmutablePublication).not.toHaveBeenCalled()
    nativeCatalog.manageNativeCatalog.mockClear()
    authentication.authorizeManager.mockRejectedValueOnce(new ManagementError(403, 'Not authorized.'))
    expect((await main(params(request))).statusCode).toBe(403)
    expect(nativeCatalog.manageNativeCatalog).not.toHaveBeenCalled()
  })
  test('presentation operations use the existing authenticated store context without changing legacy load responses', async () => {
    presentations.readPromotionPresentation.mockResolvedValueOnce(emptyPresentation(1))
    const result = await main(params({ operation: 'promotionPresentation' }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toEqual(emptyPresentation(1))
    expect(presentations.readPromotionPresentation).toHaveBeenCalledWith(db, 1, undefined)
    expect(repository.workspace).not.toHaveBeenCalled()
    presentations.savePromotionPresentation.mockResolvedValueOnce(emptyPresentation(1))
    const request = {
      operation: 'savePromotionPresentation', version: 0,
      settings: { timeZone: 'America/New_York', storeViews: {} }, promotions: []
    }
    expect((await main(params(request))).statusCode).toBe(200)
    expect(presentations.savePromotionPresentation).toHaveBeenCalledWith(
      db, 1, expect.objectContaining({ _id: 'store:1', version: 3 }), 'approved@AdobeID', request
    )
    expect(publications.saveImmutablePublication).not.toHaveBeenCalled()
  })
  test('presentation requests cannot bypass admin authorization, inject store context or use invalid revisions', async () => {
    authentication.authorizeManager.mockRejectedValueOnce(new ManagementError(403, 'Not authorized.'))
    expect((await main(params({ operation: 'promotionPresentation' }))).statusCode).toBe(403)
    for (const invalid of [
      { operation: 'promotionPresentation', storeId: 2 },
      { operation: 'promotionPresentation', revision: '../other-store' },
      { operation: 'savePromotionPresentation', version: 0,
        settings: { timeZone: 'Invalid/Timezone', storeViews: {} }, promotions: [] }
    ]) expect((await main(params(invalid))).statusCode).toBe(400)
    expect(presentations.readPromotionPresentation).not.toHaveBeenCalled()
    expect(presentations.savePromotionPresentation).not.toHaveBeenCalled()
  })
  test('dashboard failures remain explicit and do not access editable workspace or publication paths', async () => {
    reporting.readDashboard.mockRejectedValueOnce(new Error('Fixture report unavailable'))
    const result = await main(params({ operation: 'dashboard' }))
    expect(result.statusCode).toBe(503)
    expect(result.body).toHaveProperty('error')
    expect(reporting.readDashboard).toHaveBeenCalledWith({ commerce: expect.any(Object), db, storeId: 1 })
    expect(repository.workspace).not.toHaveBeenCalled()
    expect(repository.managementCollection).not.toHaveBeenCalled()
    expect(publications.savePublication).not.toHaveBeenCalled()
  })
  test('dashboard rejects unauthenticated callers before opening storage or Commerce', async () => {
    authentication.authorizeManager.mockRejectedValueOnce(new ManagementError(401, 'Expired session'))
    expect((await main(params({ operation: 'dashboard' }))).statusCode).toBe(401)
    expect(reporting.readDashboard).not.toHaveBeenCalled()
    expect(connection.connectDatabase).not.toHaveBeenCalled()
    expect(commerce.commerceDataClient).not.toHaveBeenCalled()
  })
  test('import audit remains readable during rollout, while importing new inventory is locked', async () => {
    repository.workspace.mockResolvedValue({ ...document(), rollout: {
      id: 'rollout', revision: 'r', status: 'QUEUED', requestedAt: '', requestedBy: ''
    } })
    coupons.manageCoupons.mockResolvedValueOnce({ redemptionEnabled: false, pools: [], next: null, imports: [], importsNext: null })
    expect((await main(params({ operation: 'couponImports' }))).statusCode).toBe(200)
    expect(coupons.manageCoupons).toHaveBeenCalledTimes(1)
    const result = await main(params({
      operation: 'couponImport', poolId: '11111111-1111-4111-8111-111111111111', version: 1,
      requestId: '22222222-2222-4222-8222-222222222222', source: 'External fixture', codes: ['EXTERNAL-1111']
    }))
    expect(result.statusCode).toBe(409)
    expect(coupons.manageCoupons).toHaveBeenCalledTimes(1)
  })
  test('REST search is authenticated and does not require database access', async () => {
    commerce.searchCommerce.mockResolvedValue({ items: [{ id: 'A', label: 'Product A' }], total: 150, page: 2, pageSize: 25 })
    const result = await main(params({ operation: 'commerceSearch', entity: 'products', query: 'item', page: 2 }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toMatchObject({ total: 150, page: 2 })
    expect(commerce.searchCommerce).toHaveBeenCalledWith(expect.any(Object), 'products', 'item', 2, 25, undefined)
    expect(connection.connectDatabase).not.toHaveBeenCalled()
  })
  test('REST status returns only the associated connection and safe webhook metadata', async () => {
    commerce.workspaceAvailable.mockResolvedValue(true)
    expect((await main(params({ operation: 'commerceStatus' }))).body).toMatchObject({ source: 'association', currency: 'USD', webhooks: [] })
    expect(connection.connectDatabase).not.toHaveBeenCalled()
  })
  test('database status failures return an explicit error, never a successful connection claim', async () => {
    commerce.workspaceAvailable.mockRejectedValueOnce(new Error('Storage permission denied'))
    const result = await main(params({ operation: 'commerceStatus' }))
    expect(result.statusCode).toBe(503)
    expect(result.body).toHaveProperty('error')
  })
  test('status overlaps independent storage and webhook reads and drains both before returning a failure', async () => {
    let releaseStorage!: () => void
    let releaseHooks!: () => void
    const storageGate = new Promise<void>(resolve => { releaseStorage = resolve })
    const hookGate = new Promise<void>(resolve => { releaseHooks = resolve })
    commerce.workspaceAvailable.mockImplementationOnce(async () => { await storageGate; throw new Error('Storage unavailable') })
    commerce.commerceWebhooks.mockImplementationOnce(async () => { await hookGate; return [] })
    let settled = false
    const pending = main(params({ operation: 'commerceStatus' })).then(result => { settled = true; return result })
    await new Promise(setImmediate)
    expect(commerce.workspaceAvailable).toHaveBeenCalledTimes(1)
    expect(commerce.commerceWebhooks).toHaveBeenCalledTimes(1)
    releaseStorage()
    await new Promise(setImmediate)
    expect(settled).toBe(false)
    releaseHooks()
    expect((await pending).statusCode).toBe(503)
  })
  test('REST discovery rejects unauthenticated users before calling Commerce', async () => {
    authentication.authorizeManager.mockRejectedValue(new ManagementError(401, 'Expired session'))
    expect((await main(params({ operation: 'commerceSearch', entity: 'customers' }))).statusCode).toBe(401)
    expect(commerce.commerceDataClient).not.toHaveBeenCalled()
  })
  test('malformed discovery pagination rejects instead of silently returning an empty list', async () => {
    expect((await main(params({ operation: 'commerceSearch', entity: 'products', pageSize: 101 }))).statusCode).toBe(400)
    expect(commerce.commerceDataClient).not.toHaveBeenCalled()
  })
  test('reports the expiry of a previously confirmed deployment without substituting publication metadata', async () => {
    repository.workspace.mockResolvedValue({
      ...document(), liveRevision: 'deployed-revision', liveExpiresAt: '2025-01-01T00:00:00Z', deployedRules: [rule()]
    })
    const result = await main(params({ operation: 'load' }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toMatchObject({ liveRevision: 'deployed-revision', liveExpiresAt: '2025-01-01T00:00:00Z' })
  })
  test('loading records the store codes and store map, refreshes the map every few minutes, and never blocks on Commerce', async () => {
    const codes = { storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main' }
    const update = jest.spyOn(collection, 'updateOne').mockResolvedValue({ acknowledged: true } as never)
    const input = () => ({ ...params({ operation: 'load' }), AIO_COMMERCE_AUTH_IMS_CLIENT_ID: 'server-client' })
    commerce.commerceCatalogConnection.mockResolvedValueOnce({
      baseUrl: 'https://na1-sandbox.api.commerce.adobe.com/test', currency: 'USD', ...codes, stores: storeMap
    })
    const loaded = await main(input())
    expect(loaded.statusCode).toBe(200)
    expect(update).toHaveBeenCalledWith({ _id: 'store:1' }, { $set: { storefront: codes, stores: storeMap, storesCheckedAt: expect.any(String) } })
    expect((loaded.body as { stores: unknown }).stores).toEqual(storeMap)

    update.mockClear()
    repository.workspace.mockResolvedValue({ ...document(), storefront: codes, stores: storeMap, storesCheckedAt: new Date().toISOString() })
    expect((await main(input())).statusCode).toBe(200)
    expect(update).not.toHaveBeenCalled()

    jest.spyOn(console, 'warn').mockImplementation(() => {})
    repository.workspace.mockResolvedValue(document())
    commerce.commerceCatalogConnection.mockRejectedValueOnce(new Error('Commerce down'))
    expect((await main(input())).statusCode).toBe(200)
    expect(update).not.toHaveBeenCalled()
  })
  test('untrusted browser origins are rejected before identity or database access', async () => {
    const input = params({ operation: 'load' })
    input.__ow_headers = { origin: 'https://other.invalid' }
    const result = await main(input)
    expect(result.statusCode).toBe(403)
    expect(Object.keys(result.headers).filter(key => key.toLowerCase().startsWith('access-control-'))).toEqual([])
    expect(authentication.authorizeManager).not.toHaveBeenCalled()
    expect(connection.connectDatabase).not.toHaveBeenCalled()
  })
  test('action responses leave CORS to Runtime and preflight does not touch authentication or the database', async () => {
    const result = await main({ ...params({}), __ow_method: 'options' })
    expect(result.statusCode).toBe(200)
    expect(Object.keys(result.headers).filter(key => key.toLowerCase().startsWith('access-control-'))).toEqual([])
    expect(authentication.authorizeManager).not.toHaveBeenCalled()
    expect(connection.connectDatabase).not.toHaveBeenCalled()
  })
  test('preflight from an untrusted origin is still rejected by the action', async () => {
    const result = await main({
      ...params({}), __ow_method: 'options', __ow_headers: { origin: 'https://other.invalid' }
    })
    expect(result.statusCode).toBe(403)
    expect(authentication.authorizeManager).not.toHaveBeenCalled()
    expect(connection.connectDatabase).not.toHaveBeenCalled()
  })
  test('authentication failures never reach the database', async () => {
    jest.mocked(authentication.authorizeManager).mockRejectedValue(new ManagementError(401, 'Expired session'))
    expect((await main(params({ operation: 'load' }))).statusCode).toBe(401)
    expect(connection.connectDatabase).not.toHaveBeenCalled()
  })
  test('saving free shipping publishes it like any promotion and keeps the Commerce rule in step', async () => {
    const offer = { id: 'ship', description: 'Ship free over $75', status: 'ACTIVE', priority: 10, type: 'FREE_SHIPPING',
      minimum_subtotal: 75, skus: [], requires_redemption: false, valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z' }
    jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...document(), version: 4, offers: [offer] } as never)
    commerce.commerceCatalogConnection.mockResolvedValue({
      baseUrl: 'https://na1-sandbox.api.commerce.adobe.com/test', currency: 'USD', storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main', stores: storeMap
    })
    const input = () => ({ ...params({ operation: 'save', version: 3, rules: [rule()], offers: [offer] }), AIO_COMMERCE_AUTH_IMS_CLIENT_ID: 'server-client' })
    const updateOne = jest.spyOn(collection, 'updateOne').mockResolvedValue({ acknowledged: true } as never)
    expect((await main(input())).statusCode).toBe(200)
    expect(updateOne).toHaveBeenCalledWith({ _id: 'store:1', version: 4 }, { $set: { freeShippingSynced: '4/3' } })
    expect(freeShipping.syncFreeShipping).toHaveBeenCalledWith(expect.anything(), [expect.objectContaining({ id: 'ship' })])

    jest.spyOn(console, 'error').mockImplementation(() => {})
    freeShipping.syncFreeShipping.mockRejectedValueOnce(new Error('Commerce down'))
    const failed = await main(input())
    expect(failed.statusCode).toBe(502)
    expect(failed.body).toEqual({ error: expect.stringContaining('next time Promotions opens') })

    freeShipping.syncFreeShipping.mockClear()
    expect((await main(params({ operation: 'save', version: 3, rules: [rule()], offers: [offer] }))).statusCode).toBe(503)
    expect(freeShipping.syncFreeShipping).not.toHaveBeenCalled()

    // Opening the admin finishes a sync the save could not complete, once per workspace version.
    const load = () => main({ ...params({ operation: 'load' }), AIO_COMMERCE_AUTH_IMS_CLIENT_ID: 'server-client' })
    repository.workspace.mockResolvedValue({ ...document(), offers: [offer], storefront: { storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main' } } as never)
    expect((await load()).statusCode).toBe(200)
    expect(freeShipping.syncFreeShipping).toHaveBeenCalledTimes(1)
    expect(updateOne).toHaveBeenCalledWith({ _id: 'store:1', version: 3 }, { $set: { freeShippingSynced: '3/3' } })
    repository.workspace.mockResolvedValue({ ...document(), offers: [offer], freeShippingSynced: '3/3', storefront: { storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main' } } as never)
    expect((await load()).statusCode).toBe(200)
    expect(freeShipping.syncFreeShipping).toHaveBeenCalledTimes(1)
    // A new Commerce rule format re-syncs promotions saved under the old one.
    repository.workspace.mockResolvedValue({ ...document(), offers: [offer], freeShippingSynced: '3/1', storefront: { storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main' } } as never)
    expect((await load()).statusCode).toBe(200)
    expect(freeShipping.syncFreeShipping).toHaveBeenCalledTimes(2)
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    repository.workspace.mockResolvedValue({ ...document(), offers: [offer], storefront: { storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main' } } as never)
    freeShipping.syncFreeShipping.mockRejectedValueOnce(new Error('Commerce down'))
    expect((await load()).statusCode).toBe(200)
  })
  test('saving uses compare-and-swap without starting a code deployment', async () => {
    const updated = { ...document(), version: 4, rules: [rule({ description: 'Updated offer' })] }
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue(updated)
    const result = await main(params({ operation: 'save', version: 3, rules: updated.rules }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toMatchObject({ version: 4 })
    expect(update).toHaveBeenCalledWith(
      { _id: 'store:1', version: 3 },
      expect.objectContaining({ $inc: { version: 1 }, $set: expect.objectContaining({ updatedBy: 'approved@AdobeID' }) }),
      { returnDocument: 'after' }
    )
    expect(publications.savePublication).not.toHaveBeenCalled()
  })
  test('save publishes the complete immutable snapshot before atomically switching the workspace pointer', async () => {
    let published: Snapshot | undefined
    publications.saveImmutablePublication.mockImplementation(async (_db, value) => { published = value })
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(async () => {
      if (!published) throw new Error('Publication must exist before pointer update')
      return {
        ...document(), version: 4, rules: published.rules,
        liveRevision: published.revision, liveExpiresAt: published.expires_at,
        deployedRules: published.rules, deployedOffers: published.offers,
        deployedSetupFingerprint: repository.setupFingerprint(published.config, published.base_currency_code)
      }
    })
    const fetch = jest.spyOn(globalThis, 'fetch')
    const result = await main(params({ operation: 'save', version: 3, rules: [rule(), rule({ id: 'draft', status: 'DRAFT' })] }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toMatchObject({ liveRevision: published?.revision, rules: expect.arrayContaining([expect.objectContaining({ status: 'DRAFT' })]) })
    expect(update.mock.calls[0]?.[1]).toMatchObject({
      $set: { liveRevision: published?.revision, deployedRules: published?.rules },
      $unset: { rollout: '', catalog: '', contracts: '' }
    })
    expect(published).not.toHaveProperty('catalog')
    expect(fetch).not.toHaveBeenCalled()
    expect(publications.savePublication).not.toHaveBeenCalled()
  })
  test('failed immutable publication cannot save or activate a partial workspace', async () => {
    publications.saveImmutablePublication.mockRejectedValue(new Error('Database write failed'))
    const update = jest.spyOn(collection, 'findOneAndUpdate')
    expect((await main(params({ operation: 'save', version: 3, rules: [rule()] }))).statusCode).toBe(503)
    expect(update).not.toHaveBeenCalled()
  })
  test('draft-only initial saves need no live publication', async () => {
    repository.currentPublication.mockResolvedValue(null)
    repository.workspace.mockResolvedValue({ ...document(), rules: [] })
    jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...document(), rules: [rule({ status: 'DRAFT' })], version: 4 })
    expect((await main(params({ operation: 'save', version: 3, rules: [rule({ status: 'DRAFT' })] }))).statusCode).toBe(200)
    expect(publications.saveImmutablePublication).not.toHaveBeenCalled()
  })
  test('turning all live campaigns into drafts publishes their deactivation', async () => {
    repository.workspace.mockResolvedValue({ ...document(), liveRevision: 'old-live' })
    jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...document(), version: 4 })
    expect((await main(params({ operation: 'save', version: 3, rules: [rule({ status: 'DRAFT' })] }))).statusCode).toBe(200)
    expect(publications.saveImmutablePublication).toHaveBeenCalledWith(db, expect.objectContaining({
      rules: [rule({ status: 'DRAFT' })]
    }))
  })
  test('concurrent saves cannot silently overwrite a workspace', async () => {
    jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue(null)
    expect((await main(params({ operation: 'save', version: 3, rules: [] }))).statusCode).toBe(409)
  })
  test('saves complete pricing setup and returns the same authored data and fingerprint', async () => {
    const offers = [pricingOfferSchema.parse({
      id: 'bogo', description: 'New BOGO', status: 'ACTIVE', priority: 10, skus: ['NEW'],
      valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z', type: 'BOGO', buy: 2, free: 1
    })]
    const config = { ...defaultConfig, general: { ...defaultConfig.general, execution_timeout_ms: 35 } }
    const data = { rules: [], offers, config, currency: 'EUR' }
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...document(), ...data, version: 4 })
    const result = await main(params({ operation: 'save', version: 3, ...data }))
    expect(result.statusCode).toBe(200)
    expect(update.mock.calls[0]?.[1]).toMatchObject({ $set: data })
    expect(result.body).toMatchObject({ ...data, setupFingerprint: repository.setupFingerprint(config, 'EUR') })
  })
  test('rules-only saves preserve authored offers and configuration and drop a stored legacy catalog', async () => {
    const base = snapshot()
    const data = {
      offers: [pricingOfferSchema.parse({
        id: 'bogo', type: 'BOGO', buy: 2, free: 1, description: 'BOGO', status: 'ACTIVE',
        priority: 1, skus: ['A'], valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z'
      })],
      config: base.config, currency: 'EUR'
    }
    const legacy = { catalog: [{ sku: 'A', base_unit_price: 100 }], contracts: [] }
    repository.workspace.mockResolvedValue({ ...document(), ...data, ...legacy } as ManagementDocument)
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...document(), ...data, rules: [], version: 4 })
    expect((await main(params({ operation: 'save', version: 3, rules: [] }))).statusCode).toBe(200)
    expect(update.mock.calls[0]?.[1]).toMatchObject({ $set: { ...data, rules: [] }, $unset: { catalog: '', contracts: '' } })
    expect(update.mock.calls[0]?.[1]?.$set).not.toHaveProperty('catalog')
  })
  test('server rejects forged activation and cross-type IDs before writing data', async () => {
    const update = jest.spyOn(collection, 'findOneAndUpdate')
    const base = { id: 'a', description: 'Test', status: 'ACTIVE', priority: 1, skus: ['A'], valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z' }
    expect((await main(params({ operation: 'save', version: 3, rules: [], offers: [{ ...base, type: 'SHIPPING', percent: 100, minimum_subtotal: 0 }] }))).statusCode).toBe(400)
    expect((await main(params({ operation: 'save', version: 3, rules: [rule()], offers: [{ ...base, type: 'BOGO', buy: 2, free: 1 }] }))).statusCode).toBe(400)
    expect(update).not.toHaveBeenCalled()
  })
  test('removed types cannot be authored and historical ones can be retired explicitly', async () => {
    const b2b = pricingOfferSchema.parse({
      id: 'contract', type: 'B2B_CONTRACT', company_id: 'company', unit_price: 60,
      description: 'Historical contract', status: 'ACTIVE', priority: 1, skus: ['A'],
      valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z'
    })
    const update = jest.spyOn(collection, 'findOneAndUpdate')
    expect((await main(params({ operation: 'save', version: 3, rules: [], offers: [b2b] }))).statusCode).toBe(400)
    expect(update).not.toHaveBeenCalled()
    repository.workspace.mockResolvedValue({ ...document(), offers: [b2b] })
    const archived = { ...b2b, status: 'ARCHIVED' as const }
    update.mockResolvedValue({ ...document(), offers: [archived], version: 4 })
    expect((await main(params({ operation: 'save', version: 3, rules: [], offers: [archived] }))).statusCode).toBe(200)
    const moq = { ...b2b, id: 'moq', type: 'MOQ', minimum_quantity: 2 }
    expect((await main(params({ operation: 'save', version: 3, rules: [], offers: [moq] }))).statusCode).toBe(400)
  })
  test('the first deployment uses authored config and offers without an older publication', async () => {
    const base = snapshot()
    const authored: ManagementDocument = {
      ...document(), currency: 'EUR', config: base.config,
      offers: [pricingOfferSchema.parse({
        id: 'bogo', type: 'BOGO', buy: 2, free: 1, description: 'BOGO', status: 'ACTIVE',
        priority: 1, skus: ['A'], valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z'
      })]
    }
    repository.currentPublication.mockResolvedValue(null)
    repository.workspace.mockResolvedValue(authored)
    jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...authored, version: 4 })
    documents.findDocument.mockResolvedValue({ ...authored, version: 4 })
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))
    expect((await main({
      ...params({ operation: 'deploy', version: 3, expiresAt: '2099-01-01T00:00:00Z' }),
      ROLLOUT_GITHUB_TOKEN: 'test-secret', ROLLOUT_GITHUB_REPOSITORY: 'owner/repo'
    })).statusCode).toBe(200)
    expect(publications.savePublication).toHaveBeenCalledWith(db, expect.objectContaining({
      offers: authored.offers, config: authored.config, base_currency_code: 'EUR'
    }))
  })
  test('product preview reads live Commerce data through the published binding and stores nothing', async () => {
    repository.currentPublication.mockResolvedValue(snapshot({ storefront: {
      graphqlUrl: 'https://test.api.commerce.adobe.com/tenant/graphql', storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main'
    } }))
    repository.workspace.mockResolvedValue({ ...document(), rules: [rule({ category_ids: ['10'] })] })
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      const data = body.query.includes('price') ? { products: [{ sku: 'A', name: 'Tee', __typename: 'SimpleProductView', price: { final: { amount: { value: 80, currency: 'USD' } } } }] }
        : body.query.includes('productSearch') ? { c0: { items: [{ productView: { sku: 'A' } }] } }
          : { products: [{ sku: 'A', attributes: [{ name: 'color', value: 'Blue' }] }] }
      return Response.json({ data })
    })
    const update = jest.spyOn(collection, 'findOneAndUpdate')
    const result = await main(params({ operation: 'previewProducts', skus: ['A', 'B'], customerGroup: '1' }))
    expect(result.statusCode).toBe(200)
    expect(result.body).toEqual({
      products: [{ sku: 'A', name: 'Tee', price: 80, currency: 'USD', categoryIds: ['10'], attributes: { color: 'Blue' } }],
      missing: ['B']
    })
    expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({ 'Magento-Store-View-Code': 'default', 'Magento-Customer-Group': expect.any(String) })
    expect(update).not.toHaveBeenCalled()
  })
  test('deploy cannot run without runner configuration or a store currency', async () => {
    const input = params({ operation: 'deploy', version: 3, expiresAt: '2099-01-01T00:00:00Z' })
    expect((await main(input)).statusCode).toBe(503)
    input.ROLLOUT_GITHUB_TOKEN = 'test-secret'; input.ROLLOUT_GITHUB_REPOSITORY = 'owner/repo'
    jest.mocked(repository.currentPublication).mockResolvedValue(null)
    expect((await main(input)).statusCode).toBe(400)
    expect(publications.savePublication).not.toHaveBeenCalled()
  })
  test('deploy creates an immutable publication before dispatch; accepted dispatch is not live', async () => {
    const update = jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...document(), version: 4 })
    documents.findDocument.mockResolvedValue({ ...document(), version: 4 })
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))
    const result = await main({
      ...params({ operation: 'deploy', version: 3, expiresAt: '2099-01-01T00:00:00Z' }),
      ROLLOUT_GITHUB_TOKEN: 'test-secret', ROLLOUT_GITHUB_REPOSITORY: 'owner/repo'
    })
    expect(result.statusCode).toBe(200)
    expect(result.body).toMatchObject({ liveRevision: null })
    expect(update).toHaveBeenCalledWith(
      { _id: 'store:1', version: 3 }, expect.objectContaining({
        $set: expect.objectContaining({ rollout: expect.objectContaining({ status: 'QUEUED' }) }), $inc: { version: 1 }
      }), { returnDocument: 'after' }
    )
    expect(publications.savePublication).toHaveBeenCalledWith(db, expect.objectContaining({
      rules: document().rules, revision: expect.any(String)
    }))
    expect(jest.mocked(publications.savePublication).mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0]!)
    const payload = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))
    expect(payload.event_type).toBe('promotions-rollout')
    expect(Object.keys(payload.client_payload).sort()).toEqual(['revision', 'rollout_id', 'store_id'])
  })
  test('unknown dispatch result locks the rollout and reports failure instead of success', async () => {
    jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...document(), version: 4 })
    const update = jest.spyOn(collection, 'updateOne').mockResolvedValue({
      acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null
    })
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('timeout'))
    const result = await main({
      ...params({ operation: 'deploy', version: 3, expiresAt: '2099-01-01T00:00:00Z' }),
      ROLLOUT_GITHUB_TOKEN: 'test-secret', ROLLOUT_GITHUB_REPOSITORY: 'owner/repo'
    })
    expect(result.statusCode).toBe(503)
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ 'rollout.status': 'QUEUED' }), {
      $set: expect.objectContaining({ 'rollout.status': 'DISPATCH_UNKNOWN' })
    })
  })
  test.each([[403, 'FAILED'], [500, 'DISPATCH_UNKNOWN']] as const)(
    'GitHub HTTP %i produces an explicit %s rollout state', async (status, expected) => {
      jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...document(), version: 4 })
      const update = jest.spyOn(collection, 'updateOne').mockResolvedValue({
        acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null
      })
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status }))
      const result = await main({
        ...params({ operation: 'deploy', version: 3, expiresAt: '2099-01-01T00:00:00Z' }),
        ROLLOUT_GITHUB_TOKEN: 'test-secret', ROLLOUT_GITHUB_REPOSITORY: 'owner/repo'
      })
      expect(result.statusCode).toBe(503)
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ 'rollout.status': 'QUEUED' }), {
        $set: expect.objectContaining({ 'rollout.status': expected })
      })
    }
  )
  test('publication failure records a failed rollout and never dispatches', async () => {
    jest.spyOn(collection, 'findOneAndUpdate').mockResolvedValue({ ...document(), version: 4 })
    jest.spyOn(collection, 'updateOne').mockResolvedValue({
      acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null
    })
    publications.savePublication.mockRejectedValue(new Error('database publication failed'))
    const fetch = jest.spyOn(globalThis, 'fetch')
    const result = await main({
      ...params({ operation: 'deploy', version: 3, expiresAt: '2099-01-01T00:00:00Z' }),
      ROLLOUT_GITHUB_TOKEN: 'test-secret', ROLLOUT_GITHUB_REPOSITORY: 'owner/repo'
    })
    expect(result.statusCode).toBe(503)
    expect(fetch).not.toHaveBeenCalled()
    expect(collection.updateOne).toHaveBeenCalledWith(expect.any(Object), {
      $set: expect.objectContaining({ 'rollout.status': 'FAILED' })
    })
  })
})

test('promotion labels separate date eligibility from storefront deployment', () => {
  expect(lifecycle(rule({ status: 'DRAFT' }))).toBe('Draft')
  expect(lifecycle(rule({ status: 'ARCHIVED' }))).toBe('Archived')
  expect(lifecycle(rule(), Date.parse('2030-01-01'))).toBe('Within window')
  expect(lifecycle(rule(), Date.parse('2100-01-01'))).toBe('Ended')
  expect(lifecycle(rule(), Date.parse('2010-01-01'))).toBe('Scheduled')
  expect(discountLabel(rule(), 'USD')).toBe('10% off')
  expect(sameRule(rule(), rule({ description: 'Different' }))).toBe(false)
})
test('browser API adapter requires HTTPS and propagates action errors', async () => {
  await expect(managementRequest({ endpoint: 'http://untrusted.invalid', apiKey: 'key', token: 'token', orgId: 'test@AdobeOrg' }, {})).rejects.toThrow('HTTPS')
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: 'Workspace changed' }, { status: 409 }))
  await expect(managementRequest({ endpoint: 'https://example.invalid', apiKey: 'key', token: 'token', orgId: 'test@AdobeOrg' }, {})).rejects.toThrow('Workspace changed')
})
test.each(['', '   '])('browser API adapter rejects empty organization ID %j before fetching', async orgId => {
  const fetch = jest.spyOn(globalThis, 'fetch')
  await expect(managementRequest({ endpoint: 'https://example.invalid', apiKey: 'key', token: 'token', orgId }, {}))
    .rejects.toThrow('IMS organization ID is required')
  expect(fetch).not.toHaveBeenCalled()
})
test.each([
  ['management', (settings: ConnectionSettings) => managementRequest(settings, { operation: 'load' })],
  ['REST status', (settings: ConnectionSettings) => commerceStatus(settings)],
  ['REST search', (settings: ConnectionSettings) => commerceSearch(settings, 'products', 'A')]
] as const)('%s requests send the trimmed IMS organization ID without dropping other headers', async (_name, request) => {
  const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: 'Unauthorized' }, { status: 401 }))
  await expect(request({
    endpoint: 'https://example.invalid', apiKey: 'key', token: 'token', orgId: ' test@AdobeOrg '
  })).rejects.toThrow('Unauthorized')
  expect(fetch).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({
    headers: expect.objectContaining({
      'x-gw-ims-org-id': 'test@AdobeOrg', 'x-api-key': 'key',
      'Content-Type': 'application/json', Authorization: 'Bearer token'
    })
  }))
})
