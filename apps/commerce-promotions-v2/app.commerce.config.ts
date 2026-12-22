import { defineConfig } from '@adobe/aio-commerce-lib-app/config'
import { businessSchema } from './src/config/business-fields'

// Order fields the coupon order guard and confirmation read (src/coupons/orders.ts commerceOrderSchema).
const ORDER_FIELDS = [
  'entity_id', 'quote_id', 'store_id', 'increment_id', 'customer_id', 'customer_group_id', 'customer_email',
  'base_currency_code', 'base_subtotal', 'base_discount_amount', 'base_shipping_amount'
]
const ORDER_ITEM_FIELDS = [
  'item_id', 'quote_item_id', 'parent_item_id', 'parent_item.quote_item_id', 'sku', 'qty_ordered',
  'base_price', 'base_row_total', 'base_discount_amount'
]
// Observer payloads nest the order under `data`; the order-management plugin sends it at the root.
const orderFields = (root: string) => [
  ...ORDER_FIELDS.map(name => ({ name: `order.${name}`, source: `${root}order.${name}` })),
  ...ORDER_ITEM_FIELDS.map(name => ({ name: `order.items[].${name}`, source: `${root}order.items[].${name}` }))
]

export default defineConfig({
  metadata: {
    id: 'commerce-promotions', displayName: 'Promotions and Pricing',
    description: 'Snapshot-based promotion calculation with staging and margin protection.',
    version: '0.1.0'
  },
  businessConfig: { schema: businessSchema },
  adminUi: {
    menu: {
      id: 'promotions_studio', label: 'Promotions',
      description: 'Create promotions, manage campaigns and track pricing deployments.',
      aclProtected: true
    }
  },
  webhooks: [
    {
      category: 'modification', label: 'Promotions', description: 'Cart promotion discounts on Commerce prices',
      runtimeAction: 'promotions/calculate-totals',
      webhook: {
        batch_name: 'promotions_totals', hook_name: 'promotions_totals',
        method: 'POST', webhook_type: 'after',
        webhook_method: 'plugin.magento.out_of_process_totals_collector.api.get_total_modifications.execute',
        fields: [{ name: 'total' }, { name: 'quote' }, { name: 'shippingAssignment' }]
      }
    },
    {
      category: 'validation', label: 'Coupon order guard',
      description: 'Verifies coupon reservations and order totals before Commerce places an order',
      runtimeAction: 'promotions/coupon-order-guard',
      webhook: {
        batch_name: 'coupon_order_guard', hook_name: 'coupon_order_guard',
        method: 'POST', webhook_type: 'before', webhook_method: 'observer.sales_order_place_before',
        required: true, timeout: 3000, soft_timeout: 2000,
        fallback_error_message: 'We could not confirm your coupon. Refresh the cart and try again.',
        fields: orderFields('data.')
      }
    },
    {
      label: 'Coupon order confirmation',
      description: 'Records placed orders so coupon usage is committed; the reconcile worker recovers missed signals',
      runtimeAction: 'promotions/coupon-order-confirm',
      webhook: {
        batch_name: 'coupon_order_confirm', hook_name: 'coupon_order_confirm',
        method: 'POST', webhook_type: 'after', webhook_method: 'plugin.magento.sales.api.order_management.place',
        required: false, timeout: 3000, soft_timeout: 2000, fields: orderFields('')
      }
    },
    {
      label: 'Coupon order cancellation',
      description: 'Releases coupon usage after a verified full cancellation',
      runtimeAction: 'promotions/coupon-order-cancel',
      webhook: {
        batch_name: 'coupon_order_cancel', hook_name: 'coupon_order_cancel',
        method: 'POST', webhook_type: 'after', webhook_method: 'plugin.magento.sales.api.order_management.cancel',
        required: false, timeout: 10000, soft_timeout: 10000, fields: [{ name: 'id' }]
      }
    },
    {
      label: 'Coupon cart identity',
      description: 'Links shopper carts to Commerce quotes when a quote is saved',
      runtimeAction: 'promotions/coupon-cart-identity',
      webhook: {
        batch_name: 'coupon_cart_identity', hook_name: 'coupon_cart_identity',
        method: 'POST', webhook_type: 'after', webhook_method: 'observer.sales_quote_save_after',
        required: false, timeout: 5000, soft_timeout: 2000,
        fields: [
          { name: 'quote.store_id', source: 'data.data_object.store_id' },
          { name: 'quote.items', source: 'data.data_object.items' }
        ]
      }
    },
    {
      label: 'Coupon cart item identity',
      description: 'Links newly added cart items to their Commerce quote',
      runtimeAction: 'promotions/coupon-cart-identity',
      webhook: {
        batch_name: 'coupon_cart_item_identity', hook_name: 'coupon_cart_item_identity',
        method: 'POST', webhook_type: 'after', webhook_method: 'observer.sales_quote_item_save_after',
        required: false, timeout: 5000, soft_timeout: 2000,
        fields: [
          { name: 'item.store_id', source: 'data.data_object.store_id' },
          { name: 'item.item_id', source: 'data.data_object.item_id' },
          { name: 'item.quote_id', source: 'data.data_object.quote_id' }
        ]
      }
    }
  ]
})
