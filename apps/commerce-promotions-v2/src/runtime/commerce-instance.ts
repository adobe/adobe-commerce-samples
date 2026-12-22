import { getCommerceInstance, AssociationRecordNotFoundError } from '@adobe/aio-commerce-lib-app'
import type { RuntimeParams } from '../types/webhooks'
import type { CommerceConnection } from '../types/commerce-data'
import { ManagementError } from './management-error'

export async function commerceInstance(params: RuntimeParams): Promise<Pick<CommerceConnection, 'baseUrl' | 'source'>> {
  let baseUrl: string
  let source: CommerceConnection['source'] = 'association'
  try {
    const instance = await getCommerceInstance()
    if (instance.env !== 'saas') throw new ManagementError(400, 'This REST integration currently supports Commerce SaaS instances only.')
    baseUrl = instance.baseUrl
  } catch (error) {
    if (!(error instanceof AssociationRecordNotFoundError)) throw error
    if (params.COMMERCE_REST_TEST_MODE !== 'true' || typeof params.COMMERCE_REST_TEST_BASE_URL !== 'string' || !params.COMMERCE_REST_TEST_BASE_URL) {
      throw new ManagementError(409, 'Associate the app with Commerce before loading REST data. A test URL is allowed only with explicit test mode.')
    }
    baseUrl = params.COMMERCE_REST_TEST_BASE_URL
    source = 'test override'
  }
  if (!URL.canParse(baseUrl)) throw new ManagementError(400, 'The Commerce connection must be an HTTPS Adobe Commerce SaaS tenant URL.')
  const url = new URL(baseUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || !/^[a-z0-9-]+\.api\.commerce\.adobe\.com$/i.test(url.hostname)) {
    throw new ManagementError(400, 'The Commerce connection must be an HTTPS Adobe Commerce SaaS tenant URL.')
  }
  return { baseUrl: url.href.replace(/\/$/, ''), source }
}
