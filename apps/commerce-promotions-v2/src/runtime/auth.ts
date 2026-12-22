import { createVerify } from 'node:crypto'
import { z } from 'zod'
import type { RuntimeParams } from '../types/webhooks'
import { AppError } from '../errors'

export class AuthenticationError extends AppError {
  constructor(message: string) { super('AUTHENTICATION_FAILED', message, { status: 401 }) }
}

// Only call behind Runtime's require-adobe-auth sequence; a header alone is not authentication.
export function oauthWebhookPayload(params: RuntimeParams): unknown {
  if (!params.__ow_headers?.authorization?.match(/^Bearer\s+\S+$/i)) {
    throw new AuthenticationError('Runtime OAuth authorization required')
  }
  if (!params.__ow_body || params.__ow_method?.toLowerCase() !== 'post') {
    throw new AuthenticationError('POST body required')
  }
  if (params.__ow_body.length > 2_000_000) throw new AuthenticationError('Body exceeds configured limit')
  return JSON.parse(Buffer.from(params.__ow_body, 'base64').toString('utf8'))
}

export function authenticatedPayload(params: RuntimeParams): unknown {
  if (!params.PUBLIC_KEY || !params.__ow_body || params.__ow_method?.toLowerCase() !== 'post') {
    throw new AuthenticationError('Signed POST required')
  }
  const signature = params.__ow_headers?.['x-adobe-commerce-webhook-signature']
  if (!signature) throw new AuthenticationError('Webhook signature required')
  if (params.__ow_body.length > 2_000_000) throw new AuthenticationError('Body exceeds configured limit')
  const verifier = createVerify('SHA256')
  verifier.update(params.__ow_body)
  let valid: boolean
  try {
    valid = verifier.verify(params.PUBLIC_KEY, signature, 'base64')
  } catch {
    throw new AuthenticationError('Invalid webhook verification key or signature')
  }
  if (!valid) throw new AuthenticationError('Invalid webhook signature')
  return JSON.parse(Buffer.from(params.__ow_body, 'base64').toString('utf8'))
}

const claimsSchema = z.object({
  iss: z.string(), aud: z.string(), exp: z.number(), iat: z.number(),
  store_id: z.number().int(), permissions: z.array(z.string())
})

export function evaluationTime(params: RuntimeParams, storeId: number, now: number): number {
  const preview = params.__ow_headers?.['x-promotions-preview-time']
  if (!preview) return now
  const token = params.__ow_headers?.['x-promotions-preview-authorization']?.replace(/^Bearer /, '')
  if (!token || !params.PREVIEW_PUBLIC_KEY || !params.PREVIEW_ISSUER || !params.PREVIEW_AUDIENCE) {
    throw new AuthenticationError('Preview authorization is not configured')
  }
  const [headerPart, claimsPart, signature, extra] = token.split('.')
  if (!headerPart || !claimsPart || !signature || extra) throw new AuthenticationError('Invalid preview token')
  try {
    const header: unknown = JSON.parse(Buffer.from(headerPart, 'base64url').toString())
    z.object({ alg: z.literal('RS256'), typ: z.literal('JWT') }).parse(header)
    const verifier = createVerify('RSA-SHA256')
    verifier.update(`${headerPart}.${claimsPart}`)
    if (!verifier.verify(params.PREVIEW_PUBLIC_KEY, signature, 'base64url')) throw new Error('Invalid JWT signature')
    const claims = claimsSchema.parse(JSON.parse(Buffer.from(claimsPart, 'base64url').toString()))
    if (claims.iss !== params.PREVIEW_ISSUER || claims.aud !== params.PREVIEW_AUDIENCE
      || claims.store_id !== storeId || !claims.permissions.includes('promotions:preview')
      || claims.exp * 1000 <= now || claims.iat * 1000 > now
      || claims.exp - claims.iat > 300 || claims.exp <= claims.iat) throw new Error('Invalid JWT claims')
    z.iso.datetime({ offset: true }).parse(preview)
    return Date.parse(preview)
  } catch {
    throw new AuthenticationError('Preview authorization rejected')
  }
}
