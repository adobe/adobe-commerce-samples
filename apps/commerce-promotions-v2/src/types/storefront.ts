import * as z from 'zod'

const code = z.string().min(1)

/** Store, website and store group codes Catalog Service needs as request headers. */
export const storeCodesSchema = z.object({ storeCode: code, websiteCode: code, storeGroupCode: code }).strict()
export type StoreCodes = z.infer<typeof storeCodesSchema>

/**
 * Store binding recorded with a publication. The GraphQL URL is optional: checkout derives it from the
 * App Management association and uses the recorded one only as a fallback.
 */
export const storefrontBindingSchema = z.object({
  graphqlUrl: z.url({ protocol: /^https$/ }).optional(),
  storeCode: code, websiteCode: code, storeGroupCode: code
}).strict()
export type StorefrontBinding = z.infer<typeof storefrontBindingSchema>

/** A fully resolved Catalog Service address. */
export type CatalogEndpoint = StoreCodes & { graphqlUrl: string }
