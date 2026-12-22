import { ZodError } from 'zod'

export type ErrorDetail = string | number | boolean | null

export interface AppErrorOptions {
  /** HTTP status when the error reaches an API boundary. Defaults to 500. */
  status?: number
  /** Whether the same request may succeed if retried unchanged. */
  retryable?: boolean
  /** Identifiers safe to log (never secrets, payloads or shopper data). */
  details?: Readonly<Record<string, ErrorDetail>>
  cause?: unknown
}

/**
 * Base for every intentional failure. `code` is a stable UPPER_SNAKE identifier used in logs,
 * metrics and API reason codes; `message` is human-readable and may change.
 */
export class AppError extends Error {
  readonly code: string
  readonly status: number
  readonly retryable: boolean
  readonly details?: Readonly<Record<string, ErrorDetail>>

  constructor(code: string, message: string = code, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = new.target.name
    this.code = code
    this.status = options.status ?? 500
    this.retryable = options.retryable ?? (this.status === 429 || this.status >= 503)
    if (options.details) this.details = options.details
  }
}

const CLASS_NAME = /^[A-Za-z][A-Za-z0-9]{0,60}$/

/** Stable code for any thrown value, suitable for logs and metrics. */
export function errorCode(error: unknown): string {
  if (error instanceof AppError) return error.code
  if (error instanceof ZodError) return 'INVALID_PAYLOAD'
  // A plain Error's message is never used: it may come from a dependency and contain
  // shopper data (coupon codes are uppercase too). Only AppError carries a trusted code.
  if (error instanceof Error) return error.name !== 'Error' && CLASS_NAME.test(error.name) ? error.name : 'UNEXPECTED_ERROR'
  return 'UNKNOWN_ERROR'
}

/** HTTP status for any thrown value: AppError status, 400 for schema failures, otherwise the fallback. */
export function errorStatus(error: unknown, fallback = 503): number {
  if (error instanceof AppError) return error.status
  if (error instanceof ZodError) return 400
  return fallback
}

/** Structured, log-safe fields for a failure: code, optional retryability and safe details. */
export function errorLogFields(error: unknown): { code: string; retryable?: boolean; details?: Readonly<Record<string, ErrorDetail>> } {
  return {
    code: errorCode(error),
    ...(error instanceof AppError ? { retryable: error.retryable } : {}),
    ...(error instanceof AppError && error.details ? { details: error.details } : {})
  }
}
