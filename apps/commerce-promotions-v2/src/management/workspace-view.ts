import type { ManagementDocument } from '../db/repositories/management'
import { defaultConfig, type BusinessConfig } from '../types/config'
import type { PricingOffer } from '../types/offers'
import type { Rule, Snapshot } from '../types/rules'

/** The effective workspace: saved edits first, then the live publication, then defaults. */
export interface WorkspaceView {
  rules: Rule[]
  offers: PricingOffer[]
  config: BusinessConfig
  /** Empty when neither the workspace nor a publication defines a currency. */
  currency: string
}

export function resolveWorkspace(document: ManagementDocument, baseline: Snapshot | null): WorkspaceView {
  return {
    rules: document.rules,
    offers: document.offers ?? baseline?.offers ?? [],
    config: document.config ?? baseline?.config ?? defaultConfig,
    currency: document.currency ?? baseline?.base_currency_code ?? ''
  }
}
