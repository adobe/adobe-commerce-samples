export function promotionBoundary(value: string, timeZone: string, inclusiveEnd = false): number {
  if (value.length !== 10) return Date.parse(value)
  const midnight = Date.parse(`${value}T00:00:00Z`)
  const target = new Date(midnight + (inclusiveEnd ? 86400000 : 0))
  const targetDay = target.getUTCFullYear() * 10000 + (target.getUTCMonth() + 1) * 100 + target.getUTCDate()
  const formatter = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  let low = midnight - 2 * 86400000
  let high = midnight + 3 * 86400000
  // Find the first instant of the local day, including midnight offset changes.
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    const parts = formatter.formatToParts(middle)
    const part = (type: string) => parts.find(value => value.type === type)!.value
    const date = Number(part('year')) * 10000 + Number(part('month')) * 100 + Number(part('day'))
    if (date < targetDay) low = middle + 1
    else high = middle
  }
  return low
}
