import { weightedAverageCost } from './weighted-cost'

describe('weightedAverageCost', () => {
  it('averages old stock at old cost with the new units', () => {
    expect(weightedAverageCost(10, 1000, 10, 2000)).toBe(1500)
    expect(weightedAverageCost(3, 100_000, 1, 120_000)).toBe(105_000)
  })
  it('takes the new cost when nothing was in stock', () => {
    expect(weightedAverageCost(0, 999, 5, 1234)).toBe(1234)
  })
  it('rounds to whole paisa', () => {
    expect(weightedAverageCost(2, 100, 1, 101)).toBe(100) // 100.33
    expect(weightedAverageCost(1, 100, 2, 101)).toBe(101) // 100.67
  })
})
