import { formatPKR, toPaisa } from './money'

describe('money', () => {
  it('converts rupees to whole paisa', () => {
    expect(toPaisa(12.345)).toBe(1235)
    expect(toPaisa(615700)).toBe(61_570_000)
  })

  it('formats paisa as rupees', () => {
    expect(formatPKR(123_456_700)).toBe('Rs 1,234,567')
    expect(formatPKR(150)).toBe('Rs 1.50')
    expect(formatPKR(0)).toBe('Rs 0')
    expect(formatPKR(-50_000)).toBe('-Rs 500')
  })
})
