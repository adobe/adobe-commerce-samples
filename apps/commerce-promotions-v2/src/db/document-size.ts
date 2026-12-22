import { ManagementError } from '../runtime/management-error'

/** App Builder Database (DocumentDB) rejects documents over 16 MB. */
export const DATABASE_DOCUMENT_LIMIT_BYTES = 16 * 1024 * 1024
// JSON size underestimates BSON for numeric-heavy documents; keep headroom for
// field-name/type overhead and for the workspace's deployed copies.
export const DOCUMENT_BUDGET_BYTES = 12 * 1024 * 1024

/**
 * Rejects a document that would approach the database's per-document limit, with an
 * actionable message instead of an opaque storage error after partial work.
 */
export function assertDocumentSize(label: string, document: unknown, budget = DOCUMENT_BUDGET_BYTES): number {
  const bytes = Buffer.byteLength(JSON.stringify(document) ?? '', 'utf8')
  if (bytes > budget) {
    throw new ManagementError(413, `${label} is ${(bytes / 1048576).toFixed(1)} MB, above the ${(budget / 1048576).toFixed(0)} MB storage budget. `
      + 'Reduce the published catalog (for example, include only promoted SKUs) or archive unused campaigns.')
  }
  return bytes
}
