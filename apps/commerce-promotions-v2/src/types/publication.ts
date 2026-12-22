import * as z from 'zod'
import { configSchema } from './config'
import { ruleSchema, stripRemovedCatalogFields } from './rules'
import { pricingOffersSchema, removedOfferType } from './offers'
import { promotionProfileSchema } from '../promotion-engine/types'
import { storefrontBindingSchema } from './storefront'
import { storeMapSchema } from './scope'

const currentPublicationSchema = z.object({
  store_id: z.number().int().positive(),
  base_currency_code: z.string().length(3),
  expires_at: z.iso.datetime({ offset: true }),
  use_app_management_config: z.boolean().default(true),
  config: configSchema.optional(),
  rules: z.array(ruleSchema).max(10000),
  offers: pricingOffersSchema.default([]),
  promotion_profile: promotionProfileSchema.optional(),
  storefront: storefrontBindingSchema.optional(),
  stores: storeMapSchema.optional()
}).strict().superRefine((publication, ctx) => {
  if (publication.offers.some(offer => removedOfferType(offer.type) && !['DRAFT', 'ARCHIVED'].includes(offer.status))) {
    ctx.addIssue({ code: 'custom', message: 'Unit pricing, B2B contracts, fees, quantity safeguards and payment-terms rebates are removed. Archive these campaigns before publishing.' })
  }
  if (publication.promotion_profile?.enabled && publication.promotion_profile.promotions.some(value => value.scope === 'CATALOG'
    && (['ACTIVE', 'SCHEDULED'].includes(value.status) || value.status === 'DRAFT' && value.requires_redemption))) {
    ctx.addIssue({ code: 'custom', path: ['promotion_profile'], message: 'Commerce catalog price rules own catalog pricing. Disable custom catalog definitions before publishing.' })
  }
  if (publication.rules.some(r => r.requires_redemption && !['DRAFT', 'ARCHIVED'].includes(r.status))) {
    ctx.addIssue({ code: 'custom', message: 'Distributed redemption needs an order-time reservation service; coupon rules must remain Draft or Archived.' })
  }
  if (publication.rules.some(r => r.scope === 'SHIPPING')) {
    ctx.addIssue({ code: 'custom', message: 'Shipping discounts need a supported Commerce adapter' })
  }
  if (!publication.use_app_management_config && !publication.config) {
    ctx.addIssue({ code: 'custom', message: 'Explicit configuration is required when App Management config is disabled' })
  }
})

export const publicationSchema = z.preprocess(stripRemovedCatalogFields, currentPublicationSchema)
