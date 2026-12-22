import * as z from 'zod'
import { AppError } from '../errors'
import type { DbClient } from '@adobe/aio-lib-db'
import { findDocument } from '../db/documents'
import { ManagementError } from '../runtime/management-error'

const id = z.union([z.number().int().positive().safe(), z.string().regex(/^[1-9]\d*$/)]).transform(String)
const quoteIdentitySchema = z.object({
  quote: z.object({
    store_id: z.coerce.number().int().positive(),
    items: z.array(z.object({ item_id: id, quote_id: id })).max(1000).nullish().transform(items => items ?? [])
  })
})
export const nativeCartIdentitySchema = z.union([
  quoteIdentitySchema,
  z.object({ item: z.object({ store_id: z.coerce.number().int().positive(), item_id: id, quote_id: id }) })
    .transform(({ item }) => ({
      quote: { store_id: item.store_id, items: [{ item_id: item.item_id, quote_id: item.quote_id }] }
    }))
])
interface CartItemIdentity {
  _id: string
  storeId: number
  quoteId: string
}

export async function recordCartIdentity(db: DbClient, storeId: number, quote: z.infer<typeof nativeCartIdentitySchema>['quote']) {
  if (quote.store_id !== storeId || new Set(quote.items.map(item => item.item_id)).size !== quote.items.length
    || new Set(quote.items.map(item => item.quote_id)).size > 1) {
    throw new ManagementError(409, 'Native cart identity does not match the configured store or quote.')
  }
  const collection = db.collection<CartItemIdentity>('coupon_cart_items')
  for (let offset = 0; offset < quote.items.length; offset += 5) {
    const results = await Promise.allSettled(quote.items.slice(offset, offset + 5).map(async item => {
      const saved = await collection.findOneAndUpdate(
        { _id: `${storeId}:${item.item_id}`, storeId },
        { $set: { quoteId: item.quote_id } }, { upsert: true, returnDocument: 'after' }
      )
      if (!saved || saved.quoteId !== item.quote_id) throw new AppError('COUPON_CART_IDENTITY_NOT_ACKNOWLEDGED')
    }))
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
}

export async function findQuoteForCartItem(db: DbClient, storeId: number, itemId: string) {
  const identity = await findDocument(db.collection<CartItemIdentity>('coupon_cart_items'), {
    _id: `${storeId}:${itemId}`, storeId
  })
  if (!identity) return undefined
  if (!/^[1-9]\d*$/.test(identity.quoteId)) {
    throw new ManagementError(409, 'This cart has not been linked to coupon checkout yet. Update a cart item and retry.')
  }
  return identity.quoteId
}

export async function quoteForCartItem(db: DbClient, storeId: number, itemId: string) {
  const quoteId = await findQuoteForCartItem(db, storeId, itemId)
  if (!quoteId) throw new ManagementError(409, 'This cart has not been linked to coupon checkout yet. Update a cart item and retry.')
  return quoteId
}
