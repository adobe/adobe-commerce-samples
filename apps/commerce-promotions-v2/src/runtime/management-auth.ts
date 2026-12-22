import * as z from 'zod'
import type { RuntimeParams } from '../types/webhooks'
import { ManagementError } from './management-error'
import { commerceInstance } from './commerce-instance'
export { ManagementError } from './management-error'

export interface ManagerIdentity { id: string; email?: string; name?: string }

export async function authorizeManager(params: RuntimeParams): Promise<ManagerIdentity> {
  const clientId = params.MANAGEMENT_IMS_CLIENT_ID
  if (typeof clientId !== 'string' || !clientId) {
    throw new ManagementError(503, 'Management access is not configured. Configure the IMS client.')
  }
  const token = params.__ow_headers?.authorization?.match(/^Bearer ([^\s]+)$/i)?.[1]
  if (!token || token.length > 16384) throw new ManagementError(401, 'Sign in with an Adobe IMS access token.')
  const headers = { Authorization: `Bearer ${token}`, 'x-api-key': clientId }
  const validation = await fetch('https://ims-na1.adobelogin.com/ims/validate_token/v1', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, type: 'access_token' }),
    signal: AbortSignal.timeout(4000), redirect: 'error'
  })
  if (validation.status === 401 || validation.status === 403) throw new ManagementError(401, 'Adobe session expired or invalid.')
  if (!validation.ok) throw new ManagementError(503, 'Adobe identity validation is unavailable.')
  const valid = z.object({ valid: z.boolean() }).safeParse(await validation.json())
  if (!valid.success) throw new ManagementError(503, 'Adobe returned an unexpected identity validation response.')
  if (!valid.data.valid) throw new ManagementError(401, 'Adobe session expired or invalid.')
  const profile = await fetch('https://ims-na1.adobelogin.com/ims/profile/v1', {
    headers, signal: AbortSignal.timeout(4000), redirect: 'error'
  })
  if (profile.status === 401 || profile.status === 403) throw new ManagementError(401, 'Adobe session expired or invalid.')
  if (!profile.ok) throw new ManagementError(503, 'Adobe profile is unavailable.')
  const identity = z.object({
    userId: z.string().min(1),
    email: z.email().optional(),
    name: z.string().optional(),
    first_name: z.string().optional(),
    last_name: z.string().optional(),
    emailVerified: z.union([z.boolean(), z.enum(['true', 'false'])]).optional()
  }).safeParse(await profile.json())
  if (!identity.success) throw new ManagementError(503, 'Adobe returned an unexpected profile response.')
  const { baseUrl } = await commerceInstance(params)
  // Unlike store configuration, this read requires Commerce's admin ACL.
  const access = await fetch(`${baseUrl}/V1/modules`, {
    headers, signal: AbortSignal.timeout(4000), redirect: 'error'
  })
  if (access.status === 401 || access.status === 403) {
    throw new ManagementError(403, 'Sign in with a Commerce Admin account authorized for this Commerce instance.')
  }
  if (!access.ok) throw new ManagementError(503, 'Commerce Admin access validation is unavailable.')
  if (!z.array(z.string().min(1)).min(1).safeParse(await access.json()).success) {
    throw new ManagementError(503, 'Commerce returned an unexpected admin access validation response.')
  }
  return {
    id: identity.data.userId,
    name: identity.data.name?.trim()
      || [identity.data.first_name, identity.data.last_name].map(part => part?.trim()).filter(Boolean).join(' ')
      || undefined,
    email: identity.data.emailVerified === true
      || identity.data.emailVerified === 'true' ? identity.data.email?.toLowerCase() : undefined
  }
}
