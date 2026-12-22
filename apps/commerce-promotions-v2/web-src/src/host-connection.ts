import type { ConnectionSettings } from './management'

export interface HostCredentials { token: string; orgId: string }

export function hostConnectionSettings(
  config: { endpoint: string; apiKey: string },
  getCredentials: () => HostCredentials
): ConnectionSettings {
  if (!config.endpoint || !config.apiKey) {
    throw new Error('Automatic connection is not configured. Set the Runtime namespace and MANAGEMENT_IMS_CLIENT_ID, then rebuild the UI.')
  }
  const url = new URL(config.endpoint)
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.adobeioruntime\.net$/i.test(url.hostname)
    || url.username || url.password || url.search || url.hash
    || url.pathname !== '/api/v1/web/promotions/promotions-admin') {
    throw new Error('Automatic connection requires this app’s HTTPS Runtime management action URL.')
  }
  return { ...config, token: '', orgId: '', getCredentials }
}
