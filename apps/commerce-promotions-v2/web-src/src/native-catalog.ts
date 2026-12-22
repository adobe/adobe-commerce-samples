import {
  nativeCatalogRequestSchema, nativeCatalogSavedSchema, nativeCatalogStateSchema,
  type NativeCatalogDraft, type NativeCatalogRule
} from '../../src/types/native-catalog'
import { requestManagement, type ConnectionSettings } from './management'

export const readNativeCatalog = async (settings: ConnectionSettings, page = 1) =>
  nativeCatalogStateSchema.parse(await requestManagement(settings, nativeCatalogRequestSchema.parse({ operation: 'nativeCatalogList', page })))
export const saveNativeCatalog = async (
  settings: ConnectionSettings, rule: NativeCatalogDraft, enabled: boolean, ruleId?: number, expectedFingerprint?: string
) => nativeCatalogSavedSchema.parse(await requestManagement(settings, nativeCatalogRequestSchema.parse({
  operation: 'nativeCatalogSave', rule, enabled, ...(ruleId === undefined ? {} : { ruleId, expectedFingerprint })
})))
export const setNativeCatalogStatus = async (
  settings: ConnectionSettings, rule: NativeCatalogRule, expectedFingerprint: string, enabled: boolean
) => nativeCatalogSavedSchema.parse(await requestManagement(settings, nativeCatalogRequestSchema.parse({
  operation: 'nativeCatalogStatus', ruleId: rule.rule_id, expectedFingerprint, enabled, confirmed: true
})))
export const catalogActionLabels: Record<string, string> = {
  by_percent: 'Percent off', by_fixed: 'Fixed amount off', to_percent: 'Set price to percent of original', to_fixed: 'Set price to fixed amount'
}
