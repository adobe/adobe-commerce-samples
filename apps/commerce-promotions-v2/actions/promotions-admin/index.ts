import * as z from 'zod'
import { errorLogFields } from '../../src/errors'
import { authorizeManager, ManagementError } from '../../src/runtime/management-auth'
import { response } from '../../src/runtime/webhook'
import type { RuntimeParams, ActionResponse } from '../../src/types/webhooks'
import { handleManagementRequest } from '../../src/management/router'

export async function main(params: RuntimeParams): Promise<ActionResponse> {
  const origin = params.__ow_headers?.origin
  const allowedOrigin = typeof params.MANAGEMENT_UI_ORIGIN === 'string' ? params.MANAGEMENT_UI_ORIGIN : ''
  const cors = (result: ActionResponse): ActionResponse => ({
    ...result,
    // Runtime supplies CORS headers on the public authentication sequence.
    // Adding them here produces duplicate values that browsers reject.
    headers: { ...result.headers, Vary: 'Origin', 'Cache-Control': 'no-store' }
  })
  try {
    if (origin && origin !== allowedOrigin) throw new ManagementError(403, 'This UI origin is not allowed.')
    if (params.__ow_method?.toLowerCase() === 'options') return cors(response(200, {}))
    if (params.__ow_method?.toLowerCase() !== 'post') throw new ManagementError(405, 'Use POST for management requests.')
    const user = await authorizeManager(params)
    if (!params.__ow_body || params.__ow_body.length > 2_000_000) throw new ManagementError(400, 'A management request body is required (maximum 2 MB).')
    let json: unknown
    try { json = JSON.parse(Buffer.from(params.__ow_body, 'base64').toString('utf8')) }
    catch { throw new ManagementError(400, 'Request body is not valid JSON.') }
    return cors(response(200, await handleManagementRequest(json, params, user) as ActionResponse['body']))
  } catch (error) {
    console.error(JSON.stringify({ event: 'promotion_management_failed', reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error) }))
    const status = error instanceof ManagementError ? error.status : error instanceof z.ZodError ? 400 : 503
    return cors(response(status, {
      error: error instanceof ManagementError ? error.message
        : error instanceof z.ZodError ? error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')
          : 'Management request failed. Check action logs before retrying.'
    }))
  }
}
