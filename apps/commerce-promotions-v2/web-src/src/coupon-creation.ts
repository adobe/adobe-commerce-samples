import { couponRequestSchema, type CouponPool, type CouponRequest, type CouponResponse } from '../../src/types/coupons'

export interface CouponSetupDraft {
  generate: boolean; method: 'GENERATE' | 'IMPORT'; type: 'SHARED' | 'UNIQUE'; code: string; count: string; prefix: string; maximumUses: string
}
export const initialCouponSetup = (generate: boolean): CouponSetupDraft => ({
  generate, method: 'GENERATE', type: 'SHARED', code: '', count: '10', prefix: '', maximumUses: '1000'
})
export interface CouponCreationAttempt {
  create: Extract<CouponRequest, { operation: 'couponCreatePool' }>
  issue?: Extract<CouponRequest, { operation: 'couponIssue' }>
  activate: boolean; maximumUses: number; saved: boolean; saveStarted?: boolean; saveVersion?: number
  pool?: CouponPool; batch?: CouponResponse['batch']
}
export function couponCreationAttempt(
  draft: CouponSetupDraft, promotion: { id: string; description: string; valid_to: string }, activate: boolean
): CouponCreationAttempt {
  if (!(Date.parse(promotion.valid_to) > Date.now())) throw new Error('Choose a future promotion end date before generating codes.')
  const maximumUses = draft.type === 'UNIQUE' ? 1 : Number(draft.maximumUses)
  if (!Number.isSafeInteger(maximumUses) || maximumUses < 1 || maximumUses > 1000000000) {
    throw new Error('Enter a whole-number shared code usage limit between 1 and 1,000,000,000.')
  }
  const id = crypto.randomUUID()
  let name = ''
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(promotion.description)) {
    if (name.length + segment.length > 200) break
    name += segment
  }
  const create = couponRequestSchema.parse({
    operation: 'couponCreatePool', id, promotionId: promotion.id,
    name, type: draft.type, expiresAt: promotion.valid_to, maximumUses
  })
  if (create.operation !== 'couponCreatePool') throw new Error('Invalid coupon setup.')
  if (draft.method === 'IMPORT') {
    if (activate) throw new Error('Import codes before activating this group.')
    return { create, activate: false, maximumUses, saved: false }
  }
  const issue = couponRequestSchema.safeParse({
    operation: 'couponIssue', poolId: id, version: 1, requestId: crypto.randomUUID(),
    count: draft.type === 'SHARED' ? 1 : Number(draft.count), prefix: draft.type === 'SHARED' ? '' : draft.prefix,
    ...(draft.type === 'SHARED' ? { sharedCode: draft.code } : {})
  })
  if (!issue.success || issue.data.operation !== 'couponIssue') {
    throw new Error('Enter a valid code (4-64 letters, numbers or hyphens), or 1-1,000 unique codes with an alphanumeric prefix.')
  }
  return { create, issue: issue.data, activate, maximumUses, saved: false }
}
export async function finishCouponCreation(
  attempt: CouponCreationAttempt, request: (request: CouponRequest) => Promise<CouponResponse>
): Promise<CouponPool> {
  if (!attempt.saved) throw new Error('Save the promotion before creating its codes.')
  if (!attempt.pool) {
    const created = await request(attempt.create)
    const pool = created.pools.find(item => item.id === attempt.create.id)
    if (!pool) throw new Error('Coupon setup was not acknowledged. Retry unchanged.')
    attempt.pool = pool
  }
  if (attempt.issue && !attempt.batch) {
    const issued = await request({ ...attempt.issue, version: attempt.pool.version })
    if (!issued.batch || issued.batch.count !== attempt.issue.count || issued.batch.codes.length !== attempt.issue.count) {
      throw new Error('Code generation was not acknowledged. Retry unchanged.')
    }
    attempt.batch = issued.batch
  }
  if (attempt.activate) {
    if (!attempt.issue) throw new Error('Import codes before activating this group.')
    const activated = await request({
      operation: 'couponActivatePool', poolId: attempt.pool.id,
      version: attempt.pool.version, maximumUses: attempt.maximumUses
    })
    const pool = activated.pools.find(item => item.id === attempt.pool!.id)
    if (pool?.status !== 'ACTIVE') throw new Error('Coupon activation was not acknowledged. Retry unchanged.')
    attempt.pool = pool
  }
  return attempt.pool
}
