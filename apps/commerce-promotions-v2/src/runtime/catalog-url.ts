export const CATALOG_URL_TTL_MS = 300_000
const CATALOG_URL_RETRY_MS = 30_000
let catalogUrl: { expires: number; value: Promise<string | undefined> } | undefined

/**
 * Catalog Service GraphQL URL of the associated tenant (its base URL plus /graphql), memoized per
 * container. Resolves undefined when the association cannot be read so callers can fall back. The
 * App Management library is loaded on first use to keep it off webhook cold starts that never need it.
 */
export function associatedGraphqlUrl(now = Date.now()): Promise<string | undefined> {
  if (catalogUrl && catalogUrl.expires > now) return catalogUrl.value
  const entry = {
    expires: now + CATALOG_URL_TTL_MS,
    value: import('./commerce-instance')
      .then(({ commerceInstance }) => commerceInstance({}))
      .then(({ baseUrl }) => `${baseUrl}/graphql`, (error: unknown) => {
        entry.expires = now + CATALOG_URL_RETRY_MS
        console.warn(JSON.stringify({ event: 'catalog_url_unresolved', reason: error instanceof Error ? error.message : 'unknown' }))
        return undefined
      })
  }
  catalogUrl = entry
  return entry.value
}

/** Forgets the memoized association URL (tests and re-association). */
export function clearAssociatedGraphqlUrl(): void { catalogUrl = undefined }
