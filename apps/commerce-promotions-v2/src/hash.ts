import { createHash } from 'node:crypto'

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => [key, canonical(child)]))
  }
  return value
}

/** SHA-256 of the value's JSON with object keys sorted, so equal data always hashes the same. */
export const stableHash = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
