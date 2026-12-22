import { randomUUID } from 'node:crypto'
import { AppError, errorLogFields } from '../../src/errors'
import type { DbClient } from '@adobe/aio-lib-db'
import { initialize, getConfiguration, getScopeTree, byScopeId } from '@adobe/aio-commerce-lib-config'
import { z } from 'zod'
import { businessSchema, configFromAppManagement } from '../../src/config/business-fields'
import { snapshotSchema } from '../../src/types/rules'
import { publicationSchema } from '../../src/types/publication'
import type { RuntimeParams } from '../../src/types/webhooks'
import { connectDatabase } from '../../src/db/connection-pool'
import { savePublication } from '../../src/db/repositories/publications'
import { notifyRevision } from '../../src/cache/state-sync'
import { authenticatedPayload, AuthenticationError } from '../../src/runtime/auth'
import { response } from '../../src/runtime/webhook'

export { publicationSchema }

export async function main(params: RuntimeParams) {
  let committedRevision: string | undefined
  let db: DbClient | undefined
  try {
    // Both Adobe gateway authentication and a trusted publisher signature are required.
    const payload = publicationSchema.parse(authenticatedPayload({ ...params, PUBLIC_KEY: params.PUBLISH_PUBLIC_KEY }))
    if (payload.store_id !== Number(params.COMMERCE_STORE_ID)) throw new AppError('STORE_MISMATCH')
    let config = payload.config
    if (payload.use_app_management_config) {
      await initialize({ schema: businessSchema })
      const tree = await getScopeTree()
      if (tree.fallbackError) throw new AppError('APP_MANAGEMENT_SCOPE_UNAVAILABLE', 'App Management scope tree could not be loaded', { retryable: true })
      const global = tree.scopeTree.find(scope => scope.level === 'global')
      if (!global) throw new AppError('APP_MANAGEMENT_GLOBAL_SCOPE_MISSING', 'App Management global scope is missing')
      config = configFromAppManagement((await getConfiguration(byScopeId(global.id))).config)
    }
    if (!config) throw new AppError('CONFIGURATION_REQUIRED', 'Configuration is required', { status: 400 })
    const now = new Date()
    const snapshot = snapshotSchema.parse({
      revision: `${now.getTime()}-${randomUUID()}`, published_at: now.toISOString(),
      expires_at: payload.expires_at, store_id: payload.store_id, base_currency_code: payload.base_currency_code,
      config, rules: payload.rules, offers: payload.offers,
      ...(payload.promotion_profile ? { promotion_profile: payload.promotion_profile } : {}),
      ...(payload.storefront ? { storefront: payload.storefront } : {})
    })
    db = await connectDatabase(params)
    await savePublication(db, snapshot)
    committedRevision = snapshot.revision
    await notifyRevision(snapshot.store_id, snapshot.revision)
    return response(200, {
      revision: snapshot.revision, status: 'PUBLISHED_PENDING_DEPLOYMENT',
      message: 'Export this revision, build and redeploy all pricing actions to activate.'
    })
  } catch (error) {
    console.error(JSON.stringify({
      event: 'publication_failed', committedRevision,
      reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error)
    }))
    const status = error instanceof AuthenticationError ? 401 : error instanceof z.ZodError ? 400 : 503
    return response(status, {
      error: error instanceof z.ZodError ? 'Invalid publication schema'
        : error instanceof AuthenticationError ? 'Authentication failed'
          : committedRevision ? 'Publication notification failed' : 'Publication could not complete; inspect publisher logs',
      ...(committedRevision ? { committedRevision, status: 'DATABASE_COMMITTED_NOTIFICATION_FAILED' } : {})
    })
  } finally { await db?.close() }
}
