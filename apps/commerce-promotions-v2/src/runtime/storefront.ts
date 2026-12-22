import type { RuntimeParams } from '../types/webhooks'
import { AppError } from '../errors'

export class PromotionDisplayError extends AppError {
  constructor(statusCode: number, message: string, code = statusCode >= 500 ? 'PROMOTION_DISPLAY_UNAVAILABLE' : 'PROMOTION_DISPLAY_REJECTED') {
    super(code, message, { status: statusCode })
  }
  get statusCode(): number { return this.status }
}

export function numericId(value: string): string {
  if (/^\d+$/.test(value)) return value
  const decoded = Buffer.from(value, 'base64').toString('utf8')
  if (!/^\d+$/.test(decoded) || Buffer.from(decoded).toString('base64') !== value) {
    throw new PromotionDisplayError(502, 'Commerce returned an unsupported customer identifier.')
  }
  return decoded
}

export function allowStorefrontOrigin(params: RuntimeParams): void {
  const origin = params.__ow_headers?.origin
  if (!origin) return
  if (origin === params.MANAGEMENT_UI_ORIGIN && URL.canParse(origin)) {
    const url = new URL(origin)
    if (url.protocol === 'https:' && url.origin === origin) return
  }
  const repository = params.STOREFRONT_REPOSITORY
  if (typeof repository !== 'string' || !/^[a-z0-9-]+\/[a-z0-9-]+$/.test(repository)) {
    throw new PromotionDisplayError(503, 'The promotion display storefront is not configured.')
  }
  const [owner, repo] = repository.split('/')
  if (!URL.canParse(origin)) throw new PromotionDisplayError(403, 'This storefront origin is not allowed.')
  const url = new URL(origin)
  const suffix = `--${repo}--${owner}.aem.`
  const matches = ['page', 'live'].some(domain => {
    const ending = `${suffix}${domain}`
    return url.hostname.endsWith(ending) && /^[a-z0-9-]+$/.test(url.hostname.slice(0, -ending.length))
  })
  if (url.protocol !== 'https:' || url.origin !== origin || !matches) {
    throw new PromotionDisplayError(403, 'This storefront origin is not allowed.')
  }
}
