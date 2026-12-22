import { AppError } from '../errors'
// Monetary values arrive as JavaScript numbers in major units (for example 10.075).
// Conversions use the shortest decimal representation of each operand and exact
// BigInt arithmetic, so binary floating-point error never changes a rounded result.

export type Rounding = 'HALF_UP' | 'CEIL' | 'FLOOR'

export interface MoneyUnits {
  readonly currency: string
  /** Minor units per major unit: 1 for JPY, 100 for USD and (Commerce-capped) KWD. */
  readonly scale: number
  readonly digits: number
  /** Major → minor units (half up). An optional multiplier such as quantity is applied exactly first. */
  toMinor(value: number, multiplier?: number): number
  /** Major → minor units, rounding up, optionally after an exact markup percentage. Used for floors. */
  toMinorCeil(value: number, multiplier?: number, markupPercent?: number): number
  /** Minor → major units. */
  fromMinor(minor: number): number
}

interface Decimal { c: bigint; e: number }
const TEN = 10n
const ONE: Decimal = { c: 1n, e: 0 }

function decimal(value: number): Decimal {
  if (!Number.isFinite(value) || value < 0) throw new AppError('INVALID_MONETARY_AMOUNT', 'Invalid monetary amount')
  const [mantissa = '0', exponent = '0'] = value.toString().toLowerCase().split('e')
  const [whole = '0', fraction = ''] = mantissa.split('.')
  return { c: BigInt(whole + fraction), e: Number(exponent) - fraction.length }
}
const integer = (value: number | bigint): Decimal => ({ c: BigInt(value), e: 0 })
const mul = (a: Decimal, b: Decimal): Decimal => ({ c: a.c * b.c, e: a.e + b.e })
const add = (a: Decimal, b: Decimal): Decimal => {
  const e = Math.min(a.e, b.e)
  return { c: a.c * TEN ** BigInt(a.e - e) + b.c * TEN ** BigInt(b.e - e), e }
}
function round(value: Decimal, mode: Rounding): number {
  let result: bigint
  if (value.e >= 0) result = value.c * TEN ** BigInt(value.e)
  else {
    const denominator = TEN ** BigInt(-value.e)
    result = value.c / denominator
    const remainder = value.c % denominator
    if (mode === 'CEIL' ? remainder > 0n : mode === 'HALF_UP' ? remainder * 2n >= denominator : false) result++
  }
  const minor = Number(result)
  if (!Number.isSafeInteger(minor)) throw new AppError('INVALID_MONETARY_AMOUNT', 'Invalid monetary amount')
  return minor
}
/**
 * Float fast path. The float product differs from the exact decimal product by a few ulps,
 * so its rounded result is used only when the fraction is clearly away from the rounding
 * boundary; otherwise the exact BigInt path decides. Results are identical either way.
 */
function fastRound(value: number, multiplier: number, scale: number, mode: 'HALF_UP' | 'CEIL'): number | undefined {
  const product = value * multiplier * scale
  if (!(product < 1e12)) return undefined
  const guard = 1e-9 * Math.max(1, product)
  const floor = Math.floor(product)
  const fraction = product - floor
  if (mode === 'HALF_UP') return Math.abs(fraction - 0.5) <= guard ? undefined : fraction > 0.5 ? floor + 1 : floor
  return fraction <= guard || 1 - fraction <= guard ? undefined : floor + 1
}
function assertAmount(value: number, multiplier: number): void {
  if (!Number.isFinite(value) || value < 0 || !Number.isFinite(multiplier) || multiplier < 0) throw new AppError('INVALID_MONETARY_AMOUNT', 'Invalid monetary amount')
}

const markup = (percent: number): Decimal => mul(add(integer(100), decimal(percent)), { c: 1n, e: -2 })

function assertMinor(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new AppError('INVALID_MINOR_UNITS', 'Invalid minor units')
}

/** `minor × rate ÷ 100`, exact, with the requested rounding. */
export function percentOfMinor(minor: number, rate: number, mode: Rounding = 'HALF_UP'): number {
  assertMinor(minor)
  return round(mul(mul(integer(minor), decimal(rate)), { c: 1n, e: -2 }), mode)
}

/** `minor × (100 + percent) ÷ 100`, exact, rounded up — a markup floor that is never undercut. */
export function markupMinorCeil(minor: number, percent: number): number {
  assertMinor(minor)
  return round(mul(integer(minor), markup(percent)), 'CEIL')
}

/**
 * Adobe Commerce stores and rounds quote/order amounts to two decimals for every currency
 * (its default price precision). Minor units follow the ISO 4217 exponent but never exceed
 * this, so whole-unit currencies such as JPY stay whole while three-decimal currencies such
 * as KWD reconcile with the amounts Commerce persists.
 */
export const COMMERCE_PRICE_PRECISION = 2

const digitsCache = new Map<string, number>()
export function currencyDigits(currency: string): number {
  const code = currency.toUpperCase()
  let digits = digitsCache.get(code)
  if (digits === undefined) {
    if (!/^[A-Z]{3}$/.test(code)) throw new AppError('UNSUPPORTED_CURRENCY', `Unsupported currency: ${currency}`, { details: { currency } })
    try {
      const iso = new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2
      digits = Math.min(iso, COMMERCE_PRICE_PRECISION)
    } catch { throw new AppError('UNSUPPORTED_CURRENCY', `Unsupported currency: ${currency}`, { details: { currency } }) }
    digitsCache.set(code, digits)
  }
  return digits
}

export function isSupportedCurrency(currency: string): boolean {
  try { currencyDigits(currency); return true } catch { return false }
}

const unitsCache = new Map<string, MoneyUnits>()
export function moneyFor(currency: string): MoneyUnits {
  const code = currency.toUpperCase()
  let units = unitsCache.get(code)
  if (!units) {
    const digits = currencyDigits(code)
    const scale = 10 ** digits
    const factor = integer(scale)
    units = Object.freeze({
      currency: code, scale, digits,
      toMinor: (value: number, multiplier = 1) => {
        assertAmount(value, multiplier)
        return fastRound(value, multiplier, scale, 'HALF_UP') ?? round(mul(mul(decimal(value), decimal(multiplier)), factor), 'HALF_UP')
      },
      toMinorCeil: (value: number, multiplier = 1, markupPercent = 0) => {
        assertAmount(value, multiplier)
        return (markupPercent ? undefined : fastRound(value, multiplier, scale, 'CEIL'))
          ?? round(mul(mul(mul(decimal(value), decimal(multiplier)), factor), markupPercent ? markup(markupPercent) : ONE), 'CEIL')
      },
      fromMinor: (minor: number) => {
        assertMinor(minor)
        return digits ? Number((minor / scale).toFixed(digits)) : minor
      }
    })
    unitsCache.set(code, units)
  }
  return units
}

const formatters = new Map<string, Intl.NumberFormat>()
export function currencyFormatter(currency: string): Intl.NumberFormat {
  const code = currency.toUpperCase()
  let formatter = formatters.get(code)
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: code })
    formatters.set(code, formatter)
  }
  return formatter
}
