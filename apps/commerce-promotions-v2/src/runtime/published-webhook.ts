import type { z } from 'zod'
import type { RuntimeParams, Patch, ActionResponse } from '../types/webhooks'
import { getPublishedSnapshot } from '../cache/published-cache'
import { oauthWebhookPayload } from './auth'
import { snapshotForStoreView } from '../cache/compile-snapshot'
import {
  evaluateWebhook, failedWebhook, loadProductFacts, productLookupOptions, response,
  type EvaluationContext, type WebhookOptions
} from './webhook'

export interface PublishedWebhookOptions<T> extends WebhookOptions {
  /** A payload the caller already authenticated and parsed; skips decoding the body again. */
  payload?: T
  /** A body the caller already authenticated and decoded with oauthWebhookPayload, still to be validated. */
  raw?: unknown
  /** Cart SKUs whose categories and attributes promotions may need. */
  skus?: (payload: T) => readonly string[]
  /** The cart's store view; only promotions scoped to it are evaluated. */
  storeView?: (payload: T) => number
}

export async function runPublishedWebhook<T>(
  params: RuntimeParams, schema: z.ZodType<T>,
  evaluate: (payload: T, context: EvaluationContext) => Patch[], options: PublishedWebhookOptions<T> = {}
): Promise<ActionResponse> {
  try {
    const payload = options.payload ?? schema.parse('raw' in options ? options.raw : oauthWebhookPayload(params))
    const published = await getPublishedSnapshot(params)
    const snapshot = options.storeView ? snapshotForStoreView(published, options.storeView(payload)) : published
    // A store view outside every promotion's scope (or in another currency) gets Commerce's own prices.
    if (!snapshot) return response(200, [{ op: 'success' }])
    const products = options.skus && snapshot.data.config.general.enabled && snapshot.data.config.general.execution_mode !== 'BYPASS'
      ? await loadProductFacts(snapshot, options.skus(payload), productLookupOptions(params)) : undefined
    return evaluateWebhook(params, payload, snapshot, evaluate, options, products)
  } catch (error) { return failedWebhook(error, options.failPolicy) }
}
