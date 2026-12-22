import libDb from '@adobe/aio-lib-db'
import { AppError } from '../errors'
import { createHash } from 'node:crypto'
import { getImsAuthProvider, resolveImsAuthParams } from '@adobe/aio-commerce-sdk/auth'
import type { RuntimeParams } from '../types/webhooks'

let cachedToken: { key: string; value: string; expiresAt: number } | undefined
let pendingToken: { key: string; promise: Promise<string> } | undefined

function tokenExpiry(token: string) {
  const payload = token.split('.')[1]
  if (!payload) return 0
  let claims: unknown
  try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) }
  catch { return 0 }
  if (!claims || typeof claims !== 'object') return 0
  const timestamp = (value: unknown) => typeof value === 'number' ? value
    : typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : 0
  let expiresAt = 0
  if ('exp' in claims) expiresAt = timestamp(claims.exp) * 1000
  else if ('created_at' in claims && 'expires_in' in claims) {
    const createdAt = timestamp(claims.created_at)
    const lifetime = timestamp(claims.expires_in)
    if (Number.isSafeInteger(createdAt) && createdAt > 0 && Number.isSafeInteger(lifetime) && lifetime > 0) {
      expiresAt = createdAt + lifetime
    }
  }
  return Number.isSafeInteger(expiresAt) && expiresAt > 0 ? expiresAt : 0
}

async function databaseToken(params: RuntimeParams, namespace: string, region: string) {
  const credentials = resolveImsAuthParams(params)
  const key = createHash('sha256').update(JSON.stringify([namespace, region, credentials])).digest('hex')
  if (cachedToken?.key === key && cachedToken.expiresAt > Date.now()) return cachedToken.value
  if (pendingToken?.key === key) return pendingToken.promise
  const promise = Promise.resolve().then(() => getImsAuthProvider(credentials).getAccessToken()).then(value => {
    // Only SDK-issued tokens with a readable expiry can skip repeated context/token initialization.
    const expiresAt = Math.min(tokenExpiry(value) - 60000, Date.now() + 300000)
    if (expiresAt > Date.now()) cachedToken = { key, value, expiresAt }
    return value
  }).finally(() => {
    if (pendingToken?.promise === promise) pendingToken = undefined
  })
  pendingToken = { key, promise }
  return promise
}

// libDb.init creates an HTTP client but performs no I/O; DbClient objects are cheap and
// track per-request cursors. Reuse the base client for the current token only, and keep
// returning a fresh DbClient so each caller's close() still closes only its own cursors.
let cachedBase: { key: string; base: ReturnType<typeof libDb.init> } | undefined

export async function connectDatabase(params: RuntimeParams) {
  const namespace = process.env.__OW_NAMESPACE ?? params.AIO_RUNTIME_NAMESPACE ?? params.AIO_runtime_namespace
  if (typeof namespace !== 'string' || !namespace) throw new AppError('DATABASE_NAMESPACE_MISSING', 'App Builder Runtime namespace is required for database access.')
  const region = params.AIO_DB_REGION ?? process.env.AIO_DB_REGION ?? 'amer'
  if (typeof region !== 'string' || !['amer', 'emea', 'apac', 'aus'].includes(region)) {
    throw new AppError('DATABASE_REGION_UNSUPPORTED', 'Configure a supported App Builder database region.')
  }
  const token = await databaseToken(params, namespace, region)
  const key = `${namespace}\u0000${region}\u0000${token}`
  if (cachedBase?.key !== key) {
    const base = libDb.init({ token, region, ow: { namespace } })
    cachedBase = { key, base }
    base.catch(() => { if (cachedBase?.base === base) cachedBase = undefined })
  }
  return (await cachedBase.base).connect()
}
