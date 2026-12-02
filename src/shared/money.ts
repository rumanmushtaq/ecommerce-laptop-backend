/** All money is stored as whole paisa (Rs 1 = 100 paisa) so sums never drift. */
export function toPaisa(rupees: number): number {
  return Math.round(rupees * 100)
}

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const fractional = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** 123456700 -> "Rs 1,234,567"; decimals only appear when the amount has paisa. */
export function formatPKR(paisa: number): string {
  const sign = paisa < 0 ? '-' : ''
  const abs = Math.abs(paisa)
  const text = abs % 100 === 0 ? whole.format(abs / 100) : fractional.format(abs / 100)
  return `${sign}Rs ${text}`
}
