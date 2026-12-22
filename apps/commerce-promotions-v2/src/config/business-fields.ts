import type { BusinessConfigSchema } from '@adobe/aio-commerce-lib-config'
import { AppError } from '../errors'
import { configSchema, defaultConfig, type BusinessConfig } from '../types/config'

export const businessChoices: Record<string, string[]> = {
  execution_mode: ['ACTIVE_ENFORCEMENT', 'SHADOW_SIMULATION', 'BYPASS'],
  default_stacking_mode: ['ADDITIVE', 'COMPOUND', 'BEST_VALUE']
}

export const businessSchema: BusinessConfigSchema = Object.entries(defaultConfig).flatMap(([section, values]) =>
  Object.entries(values).map(([key, value]) => {
    const name = `${section}-${key}`.replaceAll('_', '-')
    const label = `${section}: ${key}`.replaceAll('_', ' ')
    const options = businessChoices[key]
    if (options) return {
      name, label, type: 'list' as const, selectionMode: 'single' as const,
      options: options.map(option => ({ value: option, label: option })), default: String(value)
    }
    if (typeof value === 'boolean') return { name, label, type: 'boolean' as const, default: value }
    // App Management does not expose a numeric field type; validate text on publish.
    return { name, label, type: 'text' as const, default: String(value) }
  })
)

export function configFromAppManagement(entries: readonly { name: string; value: unknown }[]): BusinessConfig {
  const byName = new Map(entries.map(e => [e.name, e.value]))
  const result: Record<string, Record<string, unknown>> = {}
  for (const [section, values] of Object.entries(defaultConfig)) {
    const sectionValues: Record<string, unknown> = {}
    for (const [key, defaultValue] of Object.entries(values)) {
      const name = `${section}-${key}`.replaceAll('_', '-')
      if (!byName.has(name)) {
        throw new AppError('CONFIG_FIELD_MISSING', `Missing App Management field: ${name}`, { details: { field: name } })
      }
      const value = byName.get(name)
      if (typeof defaultValue === 'number') {
        if (typeof value !== 'string' || value.trim() === '') throw new AppError('CONFIG_FIELD_INVALID', `Invalid numeric field: ${name}`, { details: { field: name } })
        sectionValues[key] = Number(value)
      } else sectionValues[key] = value
    }
    result[section] = sectionValues
  }
  return configSchema.parse(result)
}
