import { hostConnectionSettings } from '../web-src/src/host-connection'
import { commerceStatus, commerceSearch, managementRequest } from '../web-src/src/management'

const config = {
  endpoint: 'https://test-namespace.adobeioruntime.net/api/v1/web/promotions/promotions-admin',
  apiKey: 'public-client-id'
}

afterEach(() => jest.restoreAllMocks())

test('host settings expose no token and retain only the credential getter', () => {
  const settings = hostConnectionSettings(config, () => ({ token: 'host-token', orgId: 'org@AdobeOrg' }))
  expect(settings.token).toBe('')
  expect(settings.orgId).toBe('')
  expect(JSON.stringify(settings)).not.toContain('host-token')
})

test.each([
  { ...config, endpoint: '' },
  { ...config, apiKey: '' },
  { ...config, endpoint: 'http://test-namespace.adobeioruntime.net/api/v1/web/promotions/promotions-admin' },
  { ...config, endpoint: 'https://untrusted.invalid/api/v1/web/promotions/promotions-admin' },
  { ...config, endpoint: config.endpoint + '?redirect=untrusted' },
  { ...config, endpoint: config.endpoint.replace('promotions-admin', 'other-action') },
  { ...config, endpoint: config.endpoint.replace('https://', 'https://user:password@') }
])('host bootstrap rejects missing or invalid public configuration %#', input => {
  expect(() => hostConnectionSettings(input, () => ({ token: 'token', orgId: 'org@AdobeOrg' }))).toThrow()
})

test('REST discovery, selectors and saved workspace use the latest host token on every request', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({ error: 'Test request completed' }, { status: 403 }))
  let token = 'first-host-token'
  const settings = hostConnectionSettings(config, () => ({ token, orgId: 'org@AdobeOrg' }))
  await expect(commerceStatus(settings)).rejects.toThrow('Test request completed')
  token = 'refreshed-host-token'
  await expect(commerceSearch(settings, 'products', 'A')).rejects.toThrow('Test request completed')
  await expect(managementRequest(settings, { operation: 'load' })).rejects.toThrow('Test request completed')
  expect(fetch.mock.calls.map(call => new Headers(call[1]?.headers).get('authorization')))
    .toEqual(['Bearer first-host-token', 'Bearer refreshed-host-token', 'Bearer refreshed-host-token'])
  for (const [, init] of fetch.mock.calls) {
    expect(new Headers(init?.headers).get('x-gw-ims-org-id')).toBe('org@AdobeOrg')
    expect(new Headers(init?.headers).get('x-api-key')).toBe(config.apiKey)
  }
})

test('loss of the host session prevents a request instead of reusing stale credentials', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch')
  const settings = hostConnectionSettings(config, () => { throw new Error('Host session expired') })
  await expect(commerceStatus(settings)).rejects.toThrow('Host session expired')
  expect(fetch).not.toHaveBeenCalled()
})

test('gateway messages and invalid response formats produce explicit errors', async () => {
  const settings = hostConnectionSettings(config, () => ({ token: 'host-token', orgId: 'org@AdobeOrg' }))
  jest.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ message: 'Adobe session invalid' }, { status: 401 }))
    .mockResolvedValueOnce(new Response('upstream unavailable', { status: 502 }))
  await expect(commerceStatus(settings)).rejects.toThrow('Adobe session invalid')
  await expect(commerceStatus(settings)).rejects.toThrow('invalid JSON response (HTTP 502)')
})
