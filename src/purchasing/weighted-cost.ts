/**
 * Moving weighted-average unit cost after receiving stock:
 * (oldStock × oldCost + qty × unitCost) / (oldStock + qty), rounded to whole paisa.
 */
export function weightedAverageCost(oldStock: number, oldCost: number, qty: number, unitCost: number): number {
  const stock = Math.max(oldStock, 0)
  if (stock + qty <= 0) return unitCost
  return Math.round((stock * oldCost + qty * unitCost) / (stock + qty))
}
