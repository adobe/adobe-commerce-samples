import * as z from 'zod'
import { AppError } from '../../src/errors'
import { getPublishedSnapshot } from '../../src/cache/published-cache'
import { connectDatabase } from '../../src/db/connection-pool'
import { commerceDataClient } from '../../src/runtime/commerce-data'
import { reconcileCoupons } from '../../src/coupons/reconcile'
import type { RuntimeParams } from '../../src/types/webhooks'

export async function main(params: RuntimeParams) {
  const storeId = z.coerce.number().int().positive().parse(params.COMMERCE_STORE_ID)
  const db = await connectDatabase(params)
  try {
    const { client } = await commerceDataClient(params)
    return await reconcileCoupons(db, storeId,
      id => client.get(`orders/${encodeURIComponent(id)}`, { timeout: 5000 }).json(),
      async (quoteId, orderKey) => {
        const searchParams = new URLSearchParams({ 'searchCriteria[pageSize]': '2' })
        for (const [index, [field, value]] of [['quote_id', quoteId], ['increment_id', orderKey], ['store_id', String(storeId)]].entries()) {
          const path = `searchCriteria[filterGroups][${index}][filters][0]`
          searchParams.set(`${path}[field]`, field!)
          searchParams.set(`${path}[value]`, value!)
          searchParams.set(`${path}[conditionType]`, 'eq')
        }
        const result = z.object({ items: z.array(z.unknown()), total_count: z.number().int().nonnegative() })
          .parse(await client.get('orders', { searchParams, timeout: 5000 }).json())
        if (result.total_count > 1 || result.items.length > 1) throw new AppError('COUPON_ORDER_LOOKUP_AMBIGUOUS')
        return result.items[0] ?? null
      },
      Date.now(),
      {
        snapshot: () => getPublishedSnapshot(params).catch(() => undefined),
        secret: params.COUPON_SECRET_KEY
      })
  } finally { await db.close() }
}
