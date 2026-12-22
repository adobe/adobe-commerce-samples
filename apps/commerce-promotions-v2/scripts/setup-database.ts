import { connectDatabase } from '../src/db/connection-pool'

const db = await connectDatabase(process.env)
try {
  const existing = new Set<string>((await db.listCollections()).map(collection => String(collection.name)))
  for (const name of [
    'promotion_workspaces', 'snapshots', 'business_config', 'coupon_pools', 'coupon_codes', 'coupon_batches',
    'coupon_usage', 'coupon_reservations', 'coupon_operations', 'coupon_order_signals', 'coupon_readiness', 'coupon_cart_items',
    'coupon_acceptance_diagnostics', 'coupon_shopper_carts', 'promotion_presentation_revisions',
    'promotion_profile_revisions', 'order_promotion_records', 'coupon_promotion_policies'
  ]) {
    if (!existing.has(name)) await db.createCollection(name)
  }
  await db.collection('coupon_pools').createIndex({ storeId: 1, _id: 1 })
  await db.collection('coupon_batches').createIndex({ storeId: 1, poolId: 1, status: 1, _id: 1 })
  await db.collection('coupon_reservations').createIndex({ storeId: 1, phase: 1, expiresAt: 1 })
  await db.collection('coupon_reservations').createIndex({ storeId: 1, _id: 1 })
  await db.collection('coupon_reservations').createIndex({ storeId: 1, phase: 1, compactedAt: 1, updatedAt: 1 })
  await db.collection('coupon_order_signals').createIndex({ storeId: 1, status: 1, nextAttemptAt: 1 })
  await db.collection('coupon_reservations').createIndex({ storeId: 1, phase: 1, nextCheckAt: 1 })
  console.log('App Builder database collections are ready; no business data was seeded.')
} finally { await db.close() }
