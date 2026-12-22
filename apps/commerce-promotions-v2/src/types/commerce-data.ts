import type { StoreView } from './scope'
import * as z from 'zod'

export const commerceEntitySchema = z.enum(['products', 'categories', 'customers', 'customer-groups'])
export type CommerceEntity = z.infer<typeof commerceEntitySchema>
export const commerceOptionSchema = z.object({
  id: z.string().min(1), label: z.string().min(1),
  sku: z.string().optional(), price: z.number().finite().nonnegative().optional(),
  cost: z.number().finite().nonnegative().optional(),
  productType: z.string().optional(), categoryIds: z.array(z.string()).optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()])).optional()
})
export type CommerceOption = z.infer<typeof commerceOptionSchema>
export const commerceConnectionSchema = z.object({
  baseUrl: z.string().url(), source: z.enum(['association', 'test override']),
  storeCode: z.string().min(1), currency: z.string().regex(/^[A-Z]{3}$/),
  workspaceAvailable: z.boolean(),
  webhooks: z.array(z.object({ method: z.string(), name: z.string(), fields: z.array(z.string()) })).default([])
})
export type CommerceConnection = z.infer<typeof commerceConnectionSchema>
export interface CommerceCatalogConnection extends Pick<CommerceConnection, 'baseUrl' | 'storeCode' | 'currency'> {
  websiteCode: string
  storeGroupCode: string
  /** Every storefront store view of the instance. */
  stores: StoreView[]
}
export const commerceSearchResultSchema = z.object({
  items: z.array(commerceOptionSchema), total: z.number().int().nonnegative(),
  page: z.number().int().positive(), pageSize: z.number().int().positive()
})
export type CommerceSearchResult = z.infer<typeof commerceSearchResultSchema>
