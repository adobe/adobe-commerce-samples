import { AppError } from '../errors'
export interface WeightedLine { id: string; weight: number }

export function allocateCents(total: number, lines: readonly WeightedLine[]): Map<string, number> {
  if (!Number.isSafeInteger(total) || total < 0) throw new AppError('ALLOCATION_INVALID_TOTAL', 'Invalid allocation total')
  if (new Set(lines.map(l => l.id)).size !== lines.length) throw new AppError('ALLOCATION_DUPLICATE_IDS', 'Duplicate allocation IDs')
  const eligible = lines.filter(l => l.weight > 0)
  for (const line of lines) {
    if (!Number.isSafeInteger(line.weight) || line.weight < 0) throw new AppError('ALLOCATION_INVALID_WEIGHT', 'Invalid allocation weight')
  }
  const sum = eligible.reduce((s, l) => s + l.weight, 0)
  if (!Number.isSafeInteger(sum) || total > sum) throw new AppError('ALLOCATION_EXCEEDS_ELIGIBLE', 'Discount exceeds eligible value')
  const result = new Map<string, number>(lines.map(l => [l.id, 0]))
  if (!total) return result
  // BigInt prevents rounding errors in large integer products.
  let remainder = total
  for (const line of eligible) {
    const share = Number(BigInt(total) * BigInt(line.weight) / BigInt(sum))
    result.set(line.id, share)
    remainder -= share
  }
  // Stable input order breaks ties; do not exceed any line's remaining value.
  for (const line of [...eligible].sort((a, b) => b.weight - a.weight)) {
    const current = result.get(line.id) ?? 0
    const extra = Math.min(remainder, line.weight - current)
    result.set(line.id, current + extra)
    remainder -= extra
    if (!remainder) break
  }
  if (remainder) throw new AppError('ALLOCATION_NOT_CONSERVED', 'Allocation could not conserve cents')
  return result
}
