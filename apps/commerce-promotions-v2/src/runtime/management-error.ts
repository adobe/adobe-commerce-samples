import { AppError } from '../errors'

const CODES: Readonly<Record<number, string>> = {
  400: 'INVALID_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT', 413: 'PAYLOAD_TOO_LARGE', 422: 'UNPROCESSABLE', 429: 'BUSY', 502: 'UPSTREAM_INVALID', 503: 'UNAVAILABLE'
}

/** An error whose message is safe to show to an administrator or shopper. */
export class ManagementError extends AppError {
  constructor(status: number, message: string, code = CODES[status] ?? (status >= 500 ? 'UNAVAILABLE' : 'INVALID_REQUEST')) {
    super(code, message, { status })
  }
}
