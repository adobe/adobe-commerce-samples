import * as z from 'zod'
import { AppError, errorCode, errorLogFields } from '../errors'
import { getSnapshot, type CompiledSnapshot } from '../cache/memory-cache'
import type { ActionResponse, Patch, RuntimeParams } from '../types/webhooks'
import { oauthWebhookPayload, AuthenticationError, evaluationTime } from './auth'
import { lookupProducts, PRODUCT_LOOKUP_TTL_MS, type ProductLookupOptions } from './product-lookup'
import { productLookupNeeded, type ProductFactsBySku, type VerifiedSubscriptionFacts } from '../engine/product-facts'
import { associatedGraphqlUrl } from './catalog-url'
export { productFactsFor } from '../engine/product-facts'

export interface EvaluationContext {
  snapshot: CompiledSnapshot
  time: number
  checkBudget: () => void
  authorizedPromotionIds?: ReadonlySet<string>
  /** Live categories and attributes for cart SKUs; present when the snapshot's promotions need them. */
  products?: ProductFactsBySku
  /** Authenticated subscription facts keyed by cart line item_id; present when subscription promotions are evaluated. */
  subscriptions?: ReadonlyMap<string, VerifiedSubscriptionFacts>
}

/** Lookup settings from action inputs: PRODUCT_LOOKUP_TTL_SECONDS (0 = always live). */
export function productLookupOptions(params?: RuntimeParams): ProductLookupOptions {
  const raw = (params as Record<string, unknown> | undefined)?.PRODUCT_LOOKUP_TTL_SECONDS
  const seconds = raw === undefined || raw === '' ? NaN : Number(raw)
  return { ttlMs: Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : PRODUCT_LOOKUP_TTL_MS }
}

export interface ProductFactsOptions extends ProductLookupOptions {
  /** Catalog Service URL source; defaults to the App Management association. */
  graphqlUrl?: () => Promise<string | undefined>
}

/**
 * Live product facts for the given SKUs, or undefined when no evaluable promotion targets categories or
 * attributes (most carts make no lookup).
 */
export async function loadProductFacts(
  snapshot: CompiledSnapshot, skus: readonly string[], options?: ProductFactsOptions
): Promise<ProductFactsBySku | undefined> {
  if (!productLookupNeeded(snapshot.lookup)) return undefined
  const codes = snapshot.data.storefront
  if (!codes) throw new AppError('STOREFRONT_BINDING_MISSING', 'Open the Promotions admin once to record the store codes.', { status: 503 })
  const graphqlUrl = await (options?.graphqlUrl ?? associatedGraphqlUrl)() ?? codes.graphqlUrl
  if (!graphqlUrl) throw new AppError('STOREFRONT_BINDING_MISSING', 'Associate the app with Commerce to resolve the Catalog Service URL.', { status: 503 })
  return lookupProducts({ ...codes, graphqlUrl }, skus, snapshot.lookup, options)
}

/** Adds live product facts to an evaluation context that does not have them yet. */
export async function withProductFacts<T extends EvaluationContext>(
  context: T, skus: readonly string[], options?: ProductFactsOptions
): Promise<T> {
  if (context.products) return context
  const products = await loadProductFacts(context.snapshot, skus, options)
  return products ? { ...context, products } : context
}

/** Failures of a dependency Commerce should handle with the hook's own fallback policy. */
const DEPENDENCY_FAILURES = new Set(['PRODUCT_LOOKUP_FAILED', 'STOREFRONT_BINDING_MISSING'])
export const dependencyFailed = (error: unknown) => DEPENDENCY_FAILURES.has(errorCode(error))

/**
 * What Commerce receives when evaluation fails for a reason other than authentication.
 * OPEN lets the operation continue without custom pricing; CLOSED blocks it with a retry message.
 */
export type FailPolicy = 'OPEN' | 'CLOSED'

export interface WebhookOptions {
  /** Hard evaluation budget in milliseconds; the configured execution timeout may lower it. */
  hardBudgetMs?: number
  failPolicy?: FailPolicy
}

export const FAIL_CLOSED_MESSAGE = 'Pricing is temporarily unavailable. Please try again.'
const success = (): Patch[] => [{ op: 'success' }]

/** Reads a per-webhook fail policy input (for example TOTALS_FAIL_POLICY); defaults to OPEN. */
export function webhookFailPolicy(params: RuntimeParams, input: string, fallback: FailPolicy = 'OPEN'): FailPolicy {
  const value = (params as Record<string, unknown>)[input]
  if (value === undefined || value === null || value === '') return fallback
  if (value === 'OPEN' || value === 'CLOSED') return value
  console.error(JSON.stringify({ event: 'webhook_fail_policy_invalid', input }))
  return fallback
}

export function response(statusCode: number, body: ActionResponse['body']): ActionResponse {
  return { statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body }
}

export function failedWebhook(error: unknown, policy: FailPolicy = 'OPEN'): ActionResponse {
  const unauthorized = error instanceof AuthenticationError
  console.error(JSON.stringify({
    event: unauthorized ? 'webhook_auth_rejected' : dependencyFailed(error) ? 'pricing_dependency_failed'
      : policy === 'OPEN' ? 'pricing_fail_open' : 'pricing_fail_closed',
    reason: errorCode(error), ...errorLogFields(error),
    ...(error instanceof z.ZodError ? {
      issues: error.issues.slice(0, 10).map(issue => ({ path: issue.path, code: issue.code, message: issue.message }))
    } : {})
  }))
  if (unauthorized) return response(401, { error: 'Request authentication failed' })
  // Without product data the promotions cannot be evaluated correctly; let Commerce apply the hook's policy.
  if (dependencyFailed(error)) return response(503, { error: 'Product data is temporarily unavailable.' })
  return response(200, policy === 'OPEN' ? success() : [{ op: 'exception', message: FAIL_CLOSED_MESSAGE }])
}

/** Evaluates an already authenticated and parsed payload against a resolved snapshot. */
export function evaluateWebhook<T>(
  params: RuntimeParams, payload: T, snapshot: CompiledSnapshot,
  evaluate: (payload: T, context: EvaluationContext) => Patch[], options: WebhookOptions = {},
  products?: ProductFactsBySku
): ActionResponse {
  const started = performance.now()
  const hardBudgetMs = options.hardBudgetMs ?? 40
  try {
    const storeId = Number(params.COMMERCE_STORE_ID)
    if (!Number.isSafeInteger(storeId) || storeId < 1) throw new AppError('DEPLOYMENT_STORE_NOT_CONFIGURED')
    const time = evaluationTime(params, storeId, Date.now())
    const config = snapshot.data.config.general
    const checkBudget = () => {
      if (performance.now() - started >= Math.min(config.execution_timeout_ms, hardBudgetMs)) throw new AppError('EVALUATION_BUDGET_EXCEEDED')
    }
    if (!config.enabled || config.execution_mode === 'BYPASS') return response(200, success())
    checkBudget()
    const patches = evaluate(payload, { snapshot, time, checkBudget, ...(products ? { products } : {}) })
    checkBudget()
    if (params.__ow_headers?.['x-ow-extra-logging']?.toLowerCase() === 'on') {
      console.info(JSON.stringify({
        event: 'pricing_evaluated', revision: snapshot.data.revision,
        modifications: patches.filter(patch => patch.op !== 'success').length
      }))
    }
    if (config.execution_mode === 'SHADOW_SIMULATION') {
      console.info(JSON.stringify({ event: 'shadow_evaluated', revision: snapshot.data.revision, modifications: patches.length }))
      return response(200, success())
    }
    return response(200, patches.length ? patches : success())
  } catch (error) {
    return failedWebhook(error, options.failPolicy)
  }
}

/** Runs a webhook against the bundled snapshot (or an injected provider in tests and benchmarks). */
export function runWebhook<T>(
  params: RuntimeParams,
  schema: z.ZodType<T>,
  evaluate: (payload: T, context: EvaluationContext) => Patch[],
  dependencies: { getSnapshot: (storeId: number, now: number) => CompiledSnapshot } = { getSnapshot },
  options: WebhookOptions = {}
): ActionResponse {
  try {
    const payload = schema.parse(oauthWebhookPayload(params))
    const storeId = Number(params.COMMERCE_STORE_ID)
    if (!Number.isSafeInteger(storeId) || storeId < 1) throw new AppError('DEPLOYMENT_STORE_NOT_CONFIGURED')
    return evaluateWebhook(params, payload, dependencies.getSnapshot(storeId, Date.now()), evaluate, options)
  } catch (error) {
    return failedWebhook(error, options.failPolicy)
  }
}
