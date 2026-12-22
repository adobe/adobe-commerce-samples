import * as z from 'zod'

/**
 * Settings removed when the app stopped keeping product data: prices always come from the Commerce
 * checkout payload, Commerce owns quantity rules and catalog pricing, and cost is not available at checkout.
 * Stored workspaces and publications may still contain them; they are ignored.
 */
const REMOVED_GENERAL = ['unit_pricing_mode', 'catalog_price_source'] as const
const REMOVED_SECTIONS = ['margin_protection', 'b2b_settings'] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

export function stripRemovedConfig(raw: unknown): unknown {
  if (!isRecord(raw)) return raw
  const config: Record<string, unknown> = { ...raw }
  for (const section of REMOVED_SECTIONS) delete config[section]
  if (isRecord(config.general)) {
    const general = { ...config.general }
    for (const key of REMOVED_GENERAL) delete general[key]
    config.general = general
  }
  return config
}

const currentConfigSchema = z.object({
  general: z.object({
    enabled: z.boolean().default(true),
    execution_mode: z.enum(['ACTIVE_ENFORCEMENT', 'SHADOW_SIMULATION', 'BYPASS']).default('ACTIVE_ENFORCEMENT'),
    execution_timeout_ms: z.number().int().min(1).max(40).default(35)
  }).strict().default({ enabled: true, execution_mode: 'ACTIVE_ENFORCEMENT', execution_timeout_ms: 35 }),
  stacking_behavior: z.object({
    default_stacking_mode: z.enum(['ADDITIVE', 'COMPOUND', 'BEST_VALUE']).default('COMPOUND'),
    allow_shipping_discount_override: z.boolean().default(true)
  }).strict().default({ default_stacking_mode: 'COMPOUND', allow_shipping_discount_override: true })
}).strict()

export const configSchema = z.preprocess(stripRemovedConfig, currentConfigSchema)

export type BusinessConfig = z.infer<typeof currentConfigSchema>
export const defaultConfig: BusinessConfig = configSchema.parse({})
